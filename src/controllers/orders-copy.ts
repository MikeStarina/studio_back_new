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
/** The receiver takes at most this many record ids in one check. */
const CHECK_LIMIT = 1000;

type Payload = ReturnType<typeof toOrderCopy>;
type Outcome = { kind: "accepted"; missing: string[] } | { kind: "rejected" | "unavailable"; reason: string };

/** When the full list was last compared; empty after a restart, so the first pass compares it. */
let comparedAt = 0;

/**
 * Sends copies of new and changed orders to the internal system. Off until its address, key and start date are set.
 * It only reads saved orders, so a failure here never touches the customer's order, the admin panel or Bitrix.
 */
export const startOrdersCopy = () => {
  if (!ORDERS_COPY) return;
  const { intervalMs } = ORDERS_COPY;
  const run = (): Promise<void> => pass().finally(() => setTimeout(run, intervalMs).unref());
  setTimeout(run, intervalMs).unref();
};

/**
 * Sends the change at once instead of waiting for the next pass. Call it after the order is saved, without await:
 * it starts after the current work and never throws, so the customer's request does not depend on the receiver.
 */
export const copyOrdersNow = () => {
  if (ORDERS_COPY) setImmediate(() => void pass());
};

let running = false;
let again = false;

/** Two passes never overlap: a change that comes during a pass gets one more pass after it. */
const pass = async (): Promise<void> => {
  again = true;
  if (running) return;
  running = true;
  try {
    while (again) {
      again = false;
      await copyOrders();
    }
  } catch (err) {
    console.error("Orders copy failed:", err instanceof Error ? err.name : "error");
  } finally {
    running = false;
  }
};

/** One pass, oldest first. It stops when the receiver is unavailable: the rest stay in the queue. */
const copyOrders = async (): Promise<void> => {
  if (!ORDERS_COPY || !(await compare())) return;
  const copies = new Map((await OrderCopy.find().lean<IOrderCopy[]>()).map((copy) => [copy._id, copy]));
  const from = mongoose.Types.ObjectId.createFromTime(Math.floor(ORDERS_COPY.from.getTime() / 1000));
  const orders = Order.find({ _id: { $gte: from } }, COPY_FIELDS).sort({ _id: 1 }).lean().cursor();
  for await (const order of orders) {
    const payload = toOrderCopy(order);
    const hash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const copy = copies.get(payload.source_id);
    if (!isDue(payload, hash, copy)) continue;
    const outcome = await send({ order: payload });
    await saveOutcome(payload, hash, outcome, copy);
    if (outcome.kind === "unavailable") return;
  }
};

/**
 * Tells the receiver that this server is alive and, once a day, compares the full list: an order it has lost
 * goes back to the queue. @returns whether the receiver is available.
 */
const compare = async (): Promise<boolean> => {
  const full = Date.now() - comparedAt >= DAY_MS;
  const sent = full ? (await OrderCopy.find({ sentHash: { $exists: true } }, { _id: 1 }).lean()).map((copy) => copy._id) : [];
  // An empty list is sent too: it is the sign of life.
  for (let start = 0; start === 0 || start < sent.length; start += CHECK_LIMIT) {
    const outcome = await send({ check: sent.slice(start, start + CHECK_LIMIT) });
    if (outcome.kind !== "accepted") {
      console.error(`Orders copy: no connection, ${outcome.reason}`);
      return false;
    }
    if (outcome.missing.length > 0) {
      await OrderCopy.updateMany({ _id: { $in: outcome.missing } }, { $unset: { sentHash: 1 } });
      console.log(`Orders copy: ${outcome.missing.length} lost by the receiver, sending again`);
    }
  }
  if (full) comparedAt = Date.now();
  return true;
};

const isDue = (payload: Payload, hash: string, copy?: IOrderCopy): boolean => {
  if (copy?.sentHash === hash) return false;
  // A test order is not sent, but one marked as a test later must be hidden in the copy too.
  if (payload.is_test && !copy?.sentHash) return false;
  return copy?.failedHash !== hash || !copy.retryAt || copy.retryAt.getTime() <= Date.now();
};

const send = async (body: { order: Payload } | { check: string[] }): Promise<Outcome> => {
  if (!ORDERS_COPY) return { kind: "unavailable", reason: "off" };
  try {
    const res = await fetch(ORDERS_COPY.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ORDERS_COPY.token}` },
      body: JSON.stringify(body),
      timeout: TIMEOUT_MS,
      // The key must not follow a redirect to another address.
      redirect: "error",
    });
    const answer = await res.json().catch(() => null);
    // A page of some other site may answer 200 too: only the receiver says ok.
    if (res.ok && answer?.ok === true) {
      return { kind: "accepted", missing: Array.isArray(answer.missing) ? answer.missing.map(String) : [] };
    }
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
