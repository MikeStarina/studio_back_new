import { Request, Response, NextFunction } from "express";
import { Joi } from "celebrate";
import mongoose from "mongoose";
import { randomBytes } from "crypto";
import Order from "../models/order";
import ServerError from "../utils/server-error-class";
import { isTestOrder } from "../utils/test-order";
import { copyOrdersNow } from "./orders-copy";

const text = Joi.string().trim().allow("").max(2000).default("");
const count = Joi.number().min(0).required();

const printSchema = Joi.object({
  side: Joi.string().max(40).required(),
  method: Joi.string().max(40).allow("").default(""),
  format: Joi.string().max(40).allow("").default(""),
  wCm: Joi.number().min(0).default(0),
  hCm: Joi.number().min(0).default(0),
  sourceDpi: Joi.number().integer().min(1),
});

const lineSchema = Joi.object({
  color: Joi.string().max(100).allow("").default(""),
  qty: count,
  perItem: Joi.number().min(0).default(0),
  total: count,
  sizes: Joi.array()
    .items(Joi.array().ordered(Joi.string().max(40).required(), Joi.number().integer().min(0).required()))
    .default([]),
});

const itemSchema = Joi.object({
  garment: Joi.string().max(200).required(),
  method: Joi.string().max(40).allow("").default(""),
  qty: count,
  total: count,
  fullTotal: Joi.number().min(0),
  lines: Joi.array().items(lineSchema).default([]),
  prints: Joi.array().items(printSchema).default([]),
});

const fileSchema = Joi.object({
  name: Joi.string().max(300).required(),
  title: Joi.string().max(300).allow(""),
  kind: Joi.string().max(40).allow(""),
  side: Joi.string().max(40).allow(""),
  item: Joi.number().integer().min(0),
  type: Joi.string().max(100).allow(""),
  sizeBytes: Joi.number().min(0),
  widthPx: Joi.number().integer().min(1),
  heightPx: Joi.number().integer().min(1),
  widthCm: Joi.number().min(0),
  heightCm: Joi.number().min(0),
  dpi: Joi.number().min(0),
});

const siteOrderSchema = Joi.object({
  number: Joi.string().pattern(/^ST-\d{4,}$/).required(),
  source: Joi.string().valid("constructor", "cart").default("constructor"),
  contacts: Joi.object({
    name: text,
    phone: text,
    email: text,
    telegram: text,
    comment: text,
    delivery: Joi.string().valid("pickup", "delivery").required(),
    city: text,
    address: text,
  }).required(),
  promocode: Joi.object({
    name: Joi.string().max(100).required(),
    percent: Joi.number().min(0).max(100).required(),
    fullTotal: count,
  }).allow(null),
  total: count,
  items: Joi.array().items(itemSchema).min(1).max(50).required(),
  files: Joi.array().items(fileSchema).max(200).default([]),
  roistat: Joi.string().max(100).allow(""),
});

type SiteOrderBody = {
  number: string;
  source: "constructor" | "cart";
  contacts: { name: string; phone: string; email: string; telegram: string; comment: string; delivery: string; city: string; address: string };
  promocode?: { name: string; percent: number; fullTotal: number } | null;
  total: number;
  items: Array<{
    garment: string;
    method: string;
    qty: number;
    total: number;
    lines: Array<{ color: string; qty: number; perItem: number; total: number; sizes: Array<[string, number]> }>;
    prints: Array<{ side: string; method: string; format: string; wCm: number; hCm: number; sourceDpi?: number }>;
  }>;
  files: Array<{
    name: string;
    title?: string;
    kind?: string;
    side?: string;
    item?: number;
    type?: string;
    sizeBytes?: number;
    widthPx?: number;
    heightPx?: number;
    widthCm?: number;
    heightCm?: number;
    dpi?: number;
  }>;
  roistat?: string;
};

// The print file is always rendered at full resolution, so its pixels say nothing about quality.
// Quality is the weakest customer image on that side, as the constructor measured it; previews and PDFs get none.
const withPrintSize = (file: SiteOrderBody["files"][number], items: SiteOrderBody["items"]) => {
  const print = file.item === undefined ? undefined : items[file.item]?.prints.find((p) => p.side === file.side);
  const isPrintFile = file.kind === "print_png";
  return {
    ...file,
    widthCm: isPrintFile ? print?.wCm || undefined : undefined,
    heightCm: isPrintFile ? print?.hCm || undefined : undefined,
    dpi: isPrintFile ? print?.sourceDpi : undefined,
  };
};

const sizeTotals = (lines: SiteOrderBody["items"][number]["lines"]) => {
  const totals = new Map<string, number>();
  for (const line of lines) {
    for (const [name, qty] of line.sizes) totals.set(name, (totals.get(name) ?? 0) + qty);
  }
  return [...totals].map(([name, qty]) => ({ name, qty, userQty: qty }));
};

const toOrder = (body: SiteOrderBody) => {
  const { contacts, promocode } = body;
  const isShipping = contacts.delivery === "delivery";
  return {
    order_number: body.number,
    order_key: body.number,
    source: body.source,
    imported: false,
    owner_name: contacts.name,
    owner_phone: contacts.phone,
    owner_email: contacts.email,
    owner_telegram: contacts.telegram,
    comment: contacts.comment,
    total_price: promocode?.fullTotal ?? body.total,
    discounted_price: body.total,
    promocode: promocode
      ? { name: promocode.name, mechanic: "discount", discount_ratio: 1 - promocode.percent / 100 }
      : { name: "" },
    isShipping,
    shipping: isShipping ? "Доставка по РФ" : "Самовывоз из студии",
    shipping_address: [contacts.city, contacts.address].filter(Boolean).join(", "),
    roistat: body.roistat,
    order_details: body.items.map((item) => ({
      name: item.garment,
      color: item.lines.map((line) => line.color).filter(Boolean).join(", "),
      qtyAll: item.qty,
      item_price: item.total,
      print: true,
      method: item.method,
      lines: item.lines.map((line) => ({
        color: line.color,
        qty: line.qty,
        perItem: line.perItem,
        total: line.total,
        sizes: line.sizes.map(([name, qty]) => ({ name, qty })),
      })),
      sides: item.prints,
      qty: sizeTotals(item.lines),
    })),
    print_files: body.files.map((file) => withPrintSize(file, body.items)),
  };
};

/**
 * Print orders from the site server, stored without the files (they stay in the Bitrix deal).
 * The same number sent again updates the order, so a retry never makes a duplicate.
 */
export const ingestSiteOrder = async (req: Request, res: Response, next: NextFunction) => {
  const { value, error } = siteOrderSchema.validate(req.body, { stripUnknown: true, abortEarly: false });
  if (error) return next(ServerError.error400("Некорректная заявка"));
  const body = value as SiteOrderBody;
  try {
    // After the customer's data was erased a late retry must not bring it back.
    if (await Order.exists({ order_number: body.number, anonymizedAt: { $ne: null } })) {
      return res.status(200).send({ ok: true, number: body.number, created: false });
    }
    // The mark is set once, on arrival: a repeat must not undo what the admin changed by hand.
    const result = await Order.updateOne(
      { order_number: body.number },
      { $set: toOrder(body), $setOnInsert: { isTest: isTestOrder(body.contacts) } },
      { upsert: true }
    );
    copyOrdersNow();
    return res.status(200).send({ ok: true, number: body.number, created: result.upsertedCount === 1 });
  } catch {
    return next(ServerError.error500());
  }
};

const ledgerSchema = Joi.object({
  entries: Joi.array()
    .items(
      Joi.object({
        number: Joi.string().pattern(/^ST-\d{4,}$/).required(),
        receivedAt: Joi.date().iso().required(),
        source: Joi.string().valid("constructor", "cart").default("constructor"),
        garment: Joi.string().max(1000).allow("").default(""),
        method: Joi.string().max(200).allow("").default(""),
        qty: count,
        total: count,
        promo: Joi.boolean().default(false),
      })
    )
    .max(10000)
    .required(),
});

type LedgerEntry = { number: string; receivedAt: Date; source: string; garment: string; method: string; qty: number; total: number; promo: boolean };

// The order date in the admin panel is the creation time of _id, so the id is made from the ledger time.
const idAt = (date: Date) =>
  new mongoose.Types.ObjectId(Math.floor(date.getTime() / 1000).toString(16).padStart(8, "0") + randomBytes(8).toString("hex"));

/**
 * Orders the site took before it began sending copies here. Its ledger keeps the number, time, garment,
 * quantity and total, and whether a promocode was used, but not its name; contacts and files are in the Bitrix deal.
 * An order already stored is left as it is, so the import can be repeated.
 */
export const importLedger = async (req: Request, res: Response, next: NextFunction) => {
  const { value, error } = ledgerSchema.validate(req.body, { stripUnknown: true });
  if (error) return next(ServerError.error400("Некорректный журнал"));
  const entries = value.entries as LedgerEntry[];
  try {
    let created = 0;
    for (const entry of entries) {
      const result = await Order.updateOne(
        { order_number: entry.number },
        {
          $setOnInsert: {
            _id: idAt(entry.receivedAt),
            order_key: entry.number,
            source: entry.source,
            imported: true,
            isTest: false,
            total_price: entry.total,
            discounted_price: entry.total,
            promocode: { name: entry.promo ? "применён" : "" },
            isShipping: false,
            order_details: [{ name: entry.garment, qtyAll: entry.qty, item_price: entry.total, print: true, method: entry.method }],
          },
        },
        { upsert: true, setDefaultsOnInsert: false }
      );
      created += result.upsertedCount;
    }
    return res.status(200).send({ ok: true, created, skipped: entries.length - created });
  } catch {
    return next(ServerError.error500());
  }
};
