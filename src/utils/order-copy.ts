import type { Types } from "mongoose";
import type { IOrder } from "../models/order";

type StoredOrder = Partial<IOrder> & { _id: Types.ObjectId };
type StoredItem = Partial<IOrder["order_details"][number]>;

/** Only these fields are read from the database. */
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
  shipping_address: 1,
  "shipping_city.city": 1,
  "shipping_point.code": 1,
  "shipping_point.name": 1,
  "shipping_point.location.address": 1,
  owner_name: 1,
  owner_phone: 1,
  owner_email: 1,
  owner_telegram: 1,
  comment: 1,
  anonymizedAt: 1,
  isPayed: 1,
  roistat: 1,
  "order_details.name": 1,
  "order_details.color": 1,
  "order_details.qtyAll": 1,
  "order_details.item_price": 1,
  "order_details.method": 1,
  "order_details.qty": 1,
  "order_details.lines": 1,
  "order_details.sides": 1,
  "order_details.printPrice": 1,
  "order_details.image_url": 1,
  "order_details.front_print": 1,
  "order_details.back_print": 1,
  "order_details.lsleeve_print": 1,
  "order_details.rsleeve_print": 1,
  "order_details.prints": 1,
  print_files: 1,
};

/**
 * Copy of an order with the customer's contacts; the files themselves are not sent, only what is known about them.
 * Every field is named here one by one, so a new field of the order is not sent by itself.
 * An erased order goes without the customer, and the receiver erases its copy too.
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
      name: file.title || file.name || "",
      item: file.item ?? null,
      type: file.type ?? "",
      widthPx: file.widthPx ?? null,
      heightPx: file.heightPx ?? null,
      dpi: file.dpi ?? null,
    })),
    client: toClient(order),
    comment: order.anonymizedAt ? null : long(order.comment),
    address: order.anonymizedAt ? null : long(address(order)),
    paid: Boolean(order.isPayed),
    roistat: order.roistat?.slice(0, 200) || null,
  };
};

/** The catalog cart adds the Telegram to the name: "Name · @nick". */
const NAME_WITH_TELEGRAM = /^(.*) · (@\w{3,32})$/s;

const toClient = (order: StoredOrder) => {
  if (order.anonymizedAt) return null;
  const [, name = order.owner_name, telegram] = NAME_WITH_TELEGRAM.exec(order.owner_name ?? "") ?? [];
  const client = {
    name: long(name),
    phone: long(order.owner_phone),
    email: long(order.owner_email),
    telegram: long(order.owner_telegram || telegram),
  };
  return Object.values(client).some(Boolean) ? client : null;
};

const address = ({ shipping_address, shipping_city: city, shipping_point: point }: StoredOrder) =>
  shipping_address ||
  [city?.city, point?.code && `пункт СДЭК ${point.code}`, point?.location?.address || point?.name].filter(Boolean).join(", ");

/** The catalog form does not limit the length, the receiver does. */
const long = (value?: string) => value?.trim().slice(0, 2000) || null;

const link = (value?: string) => (value && /^https?:\/\/\S+$/.test(value) && value.length <= 2000 ? value : null);

const PLACES = { front_print: "Грудь", back_print: "Спина", lsleeve_print: "Левый рукав", rsleeve_print: "Правый рукав" };

const places = (item: StoredItem) =>
  (Object.keys(PLACES) as Array<keyof typeof PLACES>)
    .filter((side) => item[side])
    .map((side) => `${PLACES[side]}: ${item[side]}`)
    .join("; ");

const toItem = (item: StoredItem) => ({
  garment: item.name ?? "",
  qty: item.qtyAll ?? 0,
  total: item.item_price ?? null,
  print_total: item.printPrice ?? null,
  image: link(item.image_url),
  places: long(places(item)),
  lines: item.lines?.length
    ? item.lines.map((line) => ({
      color: line.color ?? "",
      qty: line.qty ?? 0,
      total: line.total ?? null,
      sizes: (line.sizes ?? []).map((size) => [size.name, size.qty]),
    }))
    : cartLines(item),
  prints: [...(item.sides ?? []).map(toPrint), ...(item.prints ?? []).map(toCartPrint)],
});

/** `qty` of a catalog size is the stock left; what the customer ordered is `userQty`. */
const cartLines = (item: StoredItem) => {
  const sizes = (item.qty ?? []).filter((size) => size.userQty > 0).map((size) => [size.name, size.userQty]);
  return item.color || sizes.length > 0 ? [{ color: item.color ?? "", qty: item.qtyAll ?? 0, total: null, sizes }] : [];
};

const toPrint = (print: NonNullable<StoredItem["sides"]>[number]) => ({
  side: print.side ?? "",
  method: print.method ?? "",
  format: print.format ?? "",
  wCm: print.wCm || null,
  hCm: print.hCm || null,
  dpi: print.sourceDpi ?? null,
  price: null,
  name: "",
  file: null,
});

/** A catalog print has no side or method, its size is a text like "20x30". */
const toCartPrint = (print: Partial<NonNullable<StoredItem["prints"]>[number]>) => {
  const size = /^\s*(\d+(?:[.,]\d+)?)\s*[xх×*]\s*(\d+(?:[.,]\d+)?)/i.exec(print.size ?? "");
  const cm = (value?: string) => (value ? Number(value.replace(",", ".")) : null);
  return {
    side: "",
    method: "",
    format: print.format ?? "",
    wCm: cm(size?.[1]),
    hCm: cm(size?.[2]),
    dpi: null,
    price: print.price ?? null,
    name: print.name?.slice(0, 300) ?? "",
    file: link(print.file),
  };
};
