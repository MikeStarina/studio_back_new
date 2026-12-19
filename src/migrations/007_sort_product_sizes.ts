import type { Db, ObjectId } from "mongodb";
import { sortSizes } from "../utils/size-order";

export const id = "007_sort_product_sizes";

type Size = { name?: unknown };

/** Puts every product's sizes in order XXS → XXXL; the API keeps that order on each save. */
export async function up(db: Db): Promise<void> {
  const products = db.collection("products");
  const docs = await products.find({}, { projection: { sizes: 1 } }).toArray();
  const ops = docs.flatMap((doc) => {
    const sizes = Array.isArray(doc.sizes) ? (doc.sizes as Size[]) : [];
    const sorted = sortSizes(sizes);
    return sorted.some((size, index) => size !== sizes[index])
      ? [{ updateOne: { filter: { _id: doc._id as ObjectId }, update: { $set: { sizes: sorted } } } }]
      : [];
  });
  if (ops.length === 0) {
    console.log("007_sort_product_sizes: all sizes already in order");
    return;
  }
  const result = await products.bulkWrite(ops, { ordered: true });
  console.log(`007_sort_product_sizes: reordered sizes in ${result.modifiedCount} of ${docs.length} products`);
}
