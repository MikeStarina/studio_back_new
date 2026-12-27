import type { Db } from "mongodb";

export const id = "008_shopper_classic_price";

/** Шоппер CLASSIC: 500 → 550 ₽ in every colour. A price already changed in the admin stays. */
export async function up(db: Db): Promise<void> {
  const result = await db
    .collection("products")
    .updateMany(
      { type: "totebag", slug: /^shopper-classic-/, price: 500 },
      { $set: { price: 550, updatedAt: new Date() } }
    );
  console.log(`008_shopper_classic_price: set 550 on ${result.modifiedCount} products`);
}
