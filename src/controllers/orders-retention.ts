import { ORDER_RETENTION_DAYS } from "../config";
import Order from "../models/order";
import mongoose from "mongoose";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_EVERY_MS = DAY_MS;
const FIRST_CHECK_DELAY_MS = 60 * 1000;

// Everything that identifies the customer. Number, items, sums and promocode stay: the summary does not change.
const erase = (now: Date) => ({
  $set: {
    owner_name: "",
    owner_phone: "",
    owner_email: "",
    owner_telegram: "",
    comment: "",
    shipping_address: "",
    anonymizedAt: now,
  },
  $unset: { shipping_city: "", shipping_point: "", packages: "" },
});

/** Erases the customer's data from one order at once (the customer withdrew consent). */
export const anonymizeOrder = (id: string, now = new Date()) =>
  Order.findOneAndUpdate({ _id: id, anonymizedAt: null }, erase(now), { new: true }).lean();

/**
 * Anonymizes orders older than the retention term. The age is the creation time of the order id.
 * @returns how many orders were anonymized.
 */
export const anonymizeExpired = async ({
  now = new Date(),
  days = ORDER_RETENTION_DAYS,
}: { now?: Date; days?: number } = {}): Promise<number> => {
  const cutoff = mongoose.Types.ObjectId.createFromTime(Math.floor((now.getTime() - days * DAY_MS) / 1000));
  const result = await Order.updateMany({ _id: { $lt: cutoff }, anonymizedAt: null }, erase(now));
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
