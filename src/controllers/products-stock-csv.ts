import { Request, Response, NextFunction } from "express";
import product from "../models/product";
import ServerError from "../utils/server-error-class";

type StockRow = { row?: number; slug: string; size: string; qty: unknown };

type RowError = { row: number; slug: string; size: string; message: string };

type Change = {
  slug: string;
  name: string;
  size: string;
  from: number | null;
  to: number;
};

const SEPARATOR = ";";

// Cells starting with these characters would be read as formulas in Excel.
const safeCell = (value: unknown) => {
  const text = value === undefined || value === null ? "" : String(value);
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
};

export const exportStockCsv = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const products = await product
      .find({}, { slug: 1, name: 1, color: 1, oneCCode: 1, sizes: 1 })
      .sort({ order: 1, createdAt: 1 })
      .lean();

    const lines = [
      ["slug", "Название", "Цвет", "Код 1С", "Размер", "Остаток"].join(SEPARATOR),
      ...products.flatMap((p) =>
        (p.sizes ?? []).map((s) =>
          [p.slug, p.name, p.color, p.oneCCode, s.name, s.qty]
            .map(safeCell)
            .join(SEPARATOR)
        )
      ),
    ];

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="stock.csv"');
    return res.status(200).send(`﻿${lines.join("\r\n")}\r\n`);
  } catch {
    return next(ServerError.error500());
  }
};

const parseQty = (qty: unknown) => {
  const text = typeof qty === "string" ? qty.trim() : qty;
  if (text === "" || text === null || text === undefined) return null;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : null;
};

export const importStock = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { rows, dryRun } = req.body as { rows: StockRow[]; dryRun: boolean };
    const errors: RowError[] = [];
    const fail = (r: StockRow, index: number, message: string) =>
      errors.push({
        row: r.row ?? index + 1,
        slug: r.slug,
        size: r.size,
        message,
      });

    const slugs = [...new Set(rows.map((r) => r.slug.trim()))];
    const products = await product
      .find({ slug: { $in: slugs } }, { slug: 1, name: 1, sizes: 1 })
      .lean();
    const bySlug = new Map(products.map((p) => [p.slug as string, p]));

    const seen = new Map<string, number>();
    const changes: (Change & { productId: unknown })[] = [];
    let unchanged = 0;

    rows.forEach((r, index) => {
      const slug = r.slug.trim();
      const rowNumber = r.row ?? index + 1;
      const doc = bySlug.get(slug);
      if (!doc) return fail(r, index, "Товар с таким slug не найден");

      const wanted = r.size.trim().toLowerCase();
      const matches = (doc.sizes ?? []).filter(
        (s) => String(s.name).trim().toLowerCase() === wanted
      );
      if (matches.length !== 1) {
        return fail(
          r,
          index,
          matches.length
            ? "Размер встречается у товара несколько раз"
            : "У товара нет такого размера"
        );
      }

      const qty = parseQty(r.qty);
      if (qty === null) {
        return fail(r, index, "Остаток должен быть целым числом от 0");
      }

      const key = `${slug}\u0000${wanted}`;
      const first = seen.get(key);
      if (first !== undefined) return fail(r, index, `Повтор строки ${first}`);
      seen.set(key, rowNumber);

      const from = typeof matches[0].qty === "number" ? matches[0].qty : null;
      if (from === qty) {
        unchanged += 1;
        return;
      }
      changes.push({
        productId: doc._id,
        slug,
        name: String(doc.name ?? ""),
        size: String(matches[0].name),
        from,
        to: qty,
      });
    });

    const applied = !dryRun && errors.length === 0;

    if (applied && changes.length > 0) {
      await product.bulkWrite(
        changes.map((c) => ({
          updateOne: {
            filter: { _id: c.productId as never },
            update: { $set: { "sizes.$[s].qty": c.to } },
            arrayFilters: [{ "s.name": c.size }],
          },
        }))
      );
    }

    return res.status(200).send({
      data: {
        applied,
        changes: changes.map(({ slug, name, size, from, to }) => ({
          slug,
          name,
          size,
          from,
          to,
        })),
        unchanged,
        errors,
      },
    });
  } catch {
    return next(ServerError.error500());
  }
};
