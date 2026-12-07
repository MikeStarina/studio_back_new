import type { Db } from "mongodb";
import { isTestOrder } from "../utils/test-order";

export const id = "005_mark_test_orders";

/** Marks the test orders stored before new ones got the mark on arrival. */
export async function up(db: Db): Promise<void> {
  const orders = db.collection("orders");
  const candidates = await orders
    .find({ isTest: { $ne: true } }, { projection: { owner_name: 1, owner_phone: 1, owner_telegram: 1 } })
    .toArray();
  const ids = candidates
    .filter((o) => isTestOrder({ name: o.owner_name, phone: o.owner_phone, telegram: o.owner_telegram }))
    .map((o) => o._id);
  if (ids.length > 0) await orders.updateMany({ _id: { $in: ids } }, { $set: { isTest: true } });
  console.log(`005_mark_test_orders: marked ${ids.length}`);
}
