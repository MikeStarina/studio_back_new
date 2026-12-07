import type { Db } from "mongodb";

export const id = "004_blog_slug_unique";

/**
 * Unique index on blogs.slug. The import looks a draft up by its slug before writing,
 * so without the index two requests at once make two posts with one address.
 */
export async function up(db: Db): Promise<void> {
  const blogs = db.collection("blogs");
  const duplicates = await blogs
    .aggregate<{ _id: string; count: number }>([
      { $group: { _id: "$slug", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  if (duplicates.length > 0) {
    const slugs = duplicates.map((d) => `${d._id} (${d.count})`).join(", ");
    throw new Error(`004_blog_slug_unique: duplicate post addresses: ${slugs}`);
  }

  await blogs.createIndex({ slug: 1 }, { unique: true, name: "slug_1" });
  console.log("004_blog_slug_unique: index ready");
}
