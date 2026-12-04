import type { Db } from "mongodb";

export const id = "002_promocode_name_unique";

/**
 * Unique index on promocodes.name. Mongoose autoIndex fails silently on duplicates,
 * so build it here and stop the deploy with a readable list if duplicates exist.
 */
export async function up(db: Db): Promise<void> {
  const promocodes = db.collection("promocodes");
  const duplicates = await promocodes
    .aggregate<{ _id: string; count: number }>([
      { $group: { _id: { $toUpper: { $trim: { input: "$name" } } }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  if (duplicates.length > 0) {
    const names = duplicates.map((d) => `${d._id} (${d.count})`).join(", ");
    throw new Error(`002_promocode_name_unique: duplicate promocode names: ${names}`);
  }

  await promocodes.createIndex({ name: 1 }, { unique: true, name: "name_1" });
  console.log("002_promocode_name_unique: index ready");
}
