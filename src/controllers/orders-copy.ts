import { createHash } from "crypto";
import fetch from "node-fetch";
import { ORDERS_COPY } from "../config";
import Order from "../models/order";
import OrderCopy, { IOrderCopy } from "../models/order-copy";
import { COPY_FIELDS, toOrderCopy } from "../utils/order-copy";
import mongoose from "mongoose";

const TIMEOUT_MS = 10_000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

type Payload = ReturnType<typeof toOrderCopy>;
type Outcome = { kind: "accepted" } | { kind: "rejected" | "unavailable"; reason: string };

/**
 * Sends copies of new and changed orders to the internal system. Off until its address, key and start date are set.
 * It only reads saved orders, so a failure here never touches the customer's order, the admin panel or Bitrix.
 */
export const startOrdersCopy = () => {
  if (!ORDERS_COPY) return;
  const { intervalMs } = ORDERS_COPY;
  const run = (): Promise<unknown> =>
    copyOrders()
      .catch((err) => console.error("Orders copy failed:", err instanceof Error ? err.name : "error"))
      // The next pass is planned after this one ends: two passes never overlap.
      .finally(() => setTimeout(run, intervalMs).unref());
  setTimeout(run, intervalMs).unref();
};

/** One pass, oldest first. It stops when the receiver is unavailable: the rest stay in the queue. */
const copyOrders = async (): Promise<void> => {
  if (!ORDERS_COPY) return;
  const copies = new Map((await OrderCopy.find().lean<IOrderCopy[]>()).map((copy) => [copy._id, copy]));
  const from = mongoose.Types.ObjectId.createFromTime(Math.floor(ORDERS_COPY.from.getTime() / 1000));
  const orders = Order.find({ _id: { $gte: from } }, COPY_FIELDS).sort({ _id: 1 }).lean().cursor();
  for await (const order of orders) {
    const payload = toOrderCopy(order);
    const hash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const copy = copies.get(payload.source_id);
    if (!isDue(payload, hash, copy)) continue;
    const outcome = await send(payload);
    await saveOutcome(payload, hash, outcome, copy);
    if (outcome.kind === "unavailable") return;
  }
};

const isDue = (payload: Payload, hash: string, copy?: IOrderCopy): boolean => {
  if (copy?.sentHash === hash) return false;
  // A test order is not sent, but one marked as a test later must be hidden in the copy too.
  if (payload.is_test && !copy?.sentHash) return false;
  return copy?.failedHash !== hash || !copy.retryAt || copy.retryAt.getTime() <= Date.now();
};

const send = async (payload: Payload): Promise<Outcome> => {
  if (!ORDERS_COPY) return { kind: "unavailable", reason: "off" };
  try {
    const res = await fetch(ORDERS_COPY.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ORDERS_COPY.token}` },
      body: JSON.stringify(payload),
      timeout: TIMEOUT_MS,
      // The key must not follow a redirect to another address.
      redirect: "error",
    });
    // The answer is not needed, but an unread body would hold the connection.
    await res.text();
    if (res.ok) return { kind: "accepted" };
    const rejected = res.status === 400 || res.status === 422;
    return { kind: rejected ? "rejected" : "unavailable", reason: `HTTP ${res.status}` };
  } catch (err) {
    // The message of a fetch error has the address: only the kind of the failure is kept.
    const { type, code } = err as { type?: string; code?: string };
    return { kind: "unavailable", reason: code ?? type ?? "network" };
  }
};

const saveOutcome = async (payload: Payload, hash: string, outcome: Outcome, copy?: IOrderCopy) => {
  const { source_id: id, number } = payload;
  if (outcome.kind === "accepted") {
    await OrderCopy.updateOne(
      { _id: id },
      { $set: { sentHash: hash, failures: 0 }, $unset: { failedHash: 1, retryAt: 1 } },
      { upsert: true }
    );
    return;
  }
  const failures = copy?.failedHash === hash ? copy.failures + 1 : 1;
  // A refused order will be refused again until someone fixes it, so once a day is enough.
  const delay = outcome.kind === "rejected" ? DAY_MS : backoff(failures);
  await OrderCopy.updateOne(
    { _id: id },
    { $set: { failedHash: hash, failures, retryAt: new Date(Date.now() + delay) } },
    { upsert: true }
  );
  console.error(`Order copy ${outcome.kind}: ${number}, ${outcome.reason}, attempt ${failures}`);
};

/** 1, 2, 4 minutes and on, at most an hour (with the usual interval of a minute). */
const backoff = (failures: number) => Math.min((ORDERS_COPY?.intervalMs ?? HOUR_MS) * 2 ** (failures - 1), HOUR_MS);
