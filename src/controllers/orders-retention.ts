import { ORDER_RETENTION_DAYS, ORDER_RETENTION_FROM } from "../config";
import Order from "../models/order";
import mongoose from "mongoose";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_EVERY_MS = DAY_MS;
const FIRST_CHECK_DELAY_MS = 60 * 1000;

// Everything that identifies the customer. Number, items, sums and promocode stay: the summary does not change.
// The name is removed, not emptied: the schema refuses an empty name when the payment handler saves the order.
// A file the customer uploaded keeps their own file name, which may carry their name.
const erase = (now: Date) => [
  {
    $set: {
      owner_phone: "",
      owner_email: "",
      owner_telegram: "",
      comment: "",
      shipping_address: "",
      anonymizedAt: now,
      print_files: {
        $map: {
          input: { $ifNull: ["$print_files", []] },
          as: "file",
          in: {
            $cond: [
              { $eq: ["$$file.kind", "client"] },
              { $mergeObjects: ["$$file", { name: "", title: "Файл клиента" }] },
              "$$file",
            ],
          },
        },
      },
    },
  },
  { $unset: ["owner_name", "shipping_city", "shipping_point", "packages"] },
];

const idAt = (ms: number) => mongoose.Types.ObjectId.createFromTime(Math.floor(ms / 1000));

/** Erases the customer's data from one order at once (the customer withdrew consent). */
export const anonymizeOrder = (id: string, now = new Date()) =>
  Order.findOneAndUpdate({ _id: id, anonymizedAt: null }, erase(now), { new: true }).lean();

/**
 * Anonymizes orders older than the retention term. The age is the creation time of the order id.
 * Orders made before `from` are left alone.
 * @returns how many orders were anonymized.
 */
export const anonymizeExpired = async ({
  now = new Date(),
  days = ORDER_RETENTION_DAYS,
  from = ORDER_RETENTION_FROM,
}: { now?: Date; days?: number; from?: Date } = {}): Promise<number> => {
  const result = await Order.updateMany(
    { _id: { $gte: idAt(from.getTime()), $lt: idAt(now.getTime() - days * DAY_MS) }, anonymizedAt: null },
    erase(now)
  );
  return result.modifiedCount;
};

/** Runs the cleanup once a day. Only the count is logged: no customer data in logs. */
export const startOrderRetention = () => {
  const run = () =>
    anonymizeExpired()
      .then((count) => count && console.log(`Orders anonymized by retention term: ${count}`))
      .catch((err) => console.error("Order retention failed:", err instanceof Error ? err.message : "error"));
  setTimeout(run, FIRST_CHECK_DELAY_MS).unref();
  setInterval(run, CHECK_EVERY_MS).unref();
};
