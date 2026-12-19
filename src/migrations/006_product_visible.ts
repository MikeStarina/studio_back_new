import type { Db } from "mongodb";

export const id = "006_product_visible";

/** Existing products stay on the site: isVisible defaults to true for documents without it. */
export async function up(db: Db): Promise<void> {
  const result = await db
    .collection("products")
    .updateMany({ isVisible: { $exists: false } }, { $set: { isVisible: true } });
  console.log(`006_product_visible: set isVisible on ${result.modifiedCount} products`);
}
