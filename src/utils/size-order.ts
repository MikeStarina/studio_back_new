const LETTER_SIZES = ["XXXS", "XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL", "XXXXL", "XXXXXL", "XXXXXXL"];

/** «2XL» and «XXL» are the same size: admins type both. */
const letterRank = (name: string): number => {
  const upper = name.trim().replace(/\s+/g, "").toUpperCase();
  const multiple = upper.match(/^([2-6])XL$/);
  return LETTER_SIZES.indexOf(multiple ? `${"X".repeat(Number(multiple[1]))}L` : upper);
};

/**
 * Sort key: letter sizes XXXS…6XL first, then sizes starting with a number (kids «3-4 года 92-98 см», «44-46»)
 * by that number, then everything else («ONE SIZE») in its original order.
 */
const sizeRank = (name: string): number => {
  const letter = letterRank(name);
  if (letter !== -1) return letter;
  const number = name.trim().match(/^\d+([.,]\d+)?/);
  return number ? 1000 + Number(number[0].replace(",", ".")) : 1_000_000;
};

export const sortSizes = <T extends { name?: unknown }>(sizes: T[]): T[] =>
  sizes
    .map((size, index) => ({ size, index, rank: sizeRank(String(size?.name ?? "")) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ size }) => size);
