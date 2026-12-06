import type { Db } from "mongodb";

export const id = "003_order_number_unique";

/**
 * Unique index on orders.order_number (site orders, ST numbers). A repeated send finds the order by it,
 * so without the index two sends at once make two orders. Orders without a number are not covered.
 */
export async function up(db: Db): Promise<void> {
  const orders = db.collection("orders");
  const duplicates = await orders
    .aggregate<{ _id: string; count: number }>([
      { $match: { order_number: { $type: "string" } } },
      { $group: { _id: "$order_number", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  if (duplicates.length > 0) {
    const numbers = duplicates.map((d) => `${d._id} (${d.count})`).join(", ");
    throw new Error(`003_order_number_unique: duplicate order numbers: ${numbers}`);
  }

  await orders.createIndex(
    { order_number: 1 },
    { unique: true, name: "order_number_1", partialFilterExpression: { order_number: { $type: "string" } } }
  );
  console.log("003_order_number_unique: index ready");
}
