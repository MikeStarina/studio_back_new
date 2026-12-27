import type { Types } from "mongoose";
import type { IOrder } from "../models/order";

type StoredOrder = Partial<IOrder> & { _id: Types.ObjectId };
type StoredItem = Partial<IOrder["order_details"][number]>;

/** Only these fields are read from the database: the customer's data does not even get into memory. */
export const COPY_FIELDS = {
  order_number: 1,
  source: 1,
  isTest: 1,
  imported: 1,
  total_price: 1,
  discounted_price: 1,
  "promocode.name": 1,
  isShipping: 1,
  shipping_price: 1,
  "order_details.name": 1,
  "order_details.color": 1,
  "order_details.qtyAll": 1,
  "order_details.item_price": 1,
  "order_details.method": 1,
  "order_details.qty": 1,
  "order_details.lines": 1,
  "order_details.sides": 1,
  "order_details.prints.size": 1,
  "order_details.prints.format": 1,
  "print_files.kind": 1,
  "print_files.side": 1,
  "print_files.sizeBytes": 1,
};

/**
 * Copy of an order without the customer's data: no contacts, comment, city, address or file names.
 * Every field is named here one by one, so a new field of the order is not sent by itself.
 */
export const toOrderCopy = (order: StoredOrder) => {
  const total = order.discounted_price ?? order.total_price ?? null;
  const fullTotal = order.total_price ?? null;
  const delivery = order.isShipping ? "delivery" : "pickup";
  return {
    source_id: order._id.toHexString(),
    // The same short number the admin panel shows for an order without ST.
    number: order.order_number ?? order._id.toHexString().slice(-6).toUpperCase(),
    source: order.source === "constructor" ? "constructor" : "catalog",
    ordered_at: order._id.getTimestamp().toISOString(),
    is_test: Boolean(order.isTest),
    brief: Boolean(order.imported),
    total,
    full_total: fullTotal !== null && total !== null && fullTotal > total ? fullTotal : null,
    promocode: order.promocode?.name?.slice(0, 60) || null,
    // A short ledger record does not know how the order was received.
    delivery: order.imported ? null : delivery,
    delivery_cost: order.isShipping ? order.shipping_price ?? null : null,
    items: (order.order_details ?? []).map(toItem),
    files: (order.print_files ?? []).map((file) => ({
      kind: file.kind ?? "",
      side: file.side ?? "",
      sizeBytes: file.sizeBytes ?? null,
    })),
  };
};

const toItem = (item: StoredItem) => ({
  garment: item.name ?? "",
  qty: item.qtyAll ?? 0,
  total: item.item_price ?? null,
  lines: item.lines?.length
    ? item.lines.map((line) => ({
      color: line.color ?? "",
      qty: line.qty ?? 0,
      sizes: (line.sizes ?? []).map((size) => [size.name, size.qty]),
    }))
    : cartLines(item),
  prints: [...(item.sides ?? []).map(toPrint), ...(item.prints ?? []).map(toCartPrint)],
});

/** `qty` of a catalog size is the stock left; what the customer ordered is `userQty`. */
const cartLines = (item: StoredItem) => {
  const sizes = (item.qty ?? []).filter((size) => size.userQty > 0).map((size) => [size.name, size.userQty]);
  return item.color || sizes.length > 0 ? [{ color: item.color ?? "", qty: item.qtyAll ?? 0, sizes }] : [];
};

const toPrint = (print: NonNullable<StoredItem["sides"]>[number]) => ({
  side: print.side ?? "",
  method: print.method ?? "",
  format: print.format ?? "",
  wCm: print.wCm || null,
  hCm: print.hCm || null,
});

/** A catalog print has no side or method, its size is a text like "20x30". */
const toCartPrint = (print: { size?: string; format?: string }) => {
  const size = /^\s*(\d+(?:[.,]\d+)?)\s*[xх×*]\s*(\d+(?:[.,]\d+)?)/i.exec(print.size ?? "");
  const cm = (value?: string) => (value ? Number(value.replace(",", ".")) : null);
  return { side: "", method: "", format: print.format ?? "", wCm: cm(size?.[1]), hCm: cm(size?.[2]) };
};
