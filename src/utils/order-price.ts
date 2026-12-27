import fetch from "node-fetch";
import mongoose from "mongoose";
import Product from "../models/product";
import { IPromocode } from "../models/promocodes";
import ServerError from "./server-error-class";
import { getCdekToken } from "./cdek-token";

/** The site adds the acquiring fee to the CDEK price (ACQUIRE_RATIO on the site). */
const ACQUIRE_RATIO = 0.965;
/** A hung CDEK must not hold the customer's order. */
const CDEK_TIMEOUT_MS = 5_000;

type TSize = { name: string; userQty?: number };
type TItem = Record<string, unknown> & {
  _id?: unknown;
  name?: string;
  qty?: TSize[];
  qtyAll?: number;
  item_price?: number;
  printPrice?: number;
  prints?: unknown[];
  front_print?: string;
  back_print?: string;
  lsleeve_print?: string;
  rsleeve_print?: string;
};
type TCartOrder = {
  items: TItem[];
  order_total_price?: number;
  order_discounted_price?: number;
  isShipping?: boolean;
  shipping_city?: { code?: unknown };
  shipping_price?: number | null;
};

/**
 * Price of a catalog cart order, counted here: the request comes from the browser and its sums can be forged.
 * Prices, names and weights are taken from the catalog, the discount from the stored promocode, the delivery from CDEK.
 * An order is never lost over its price: what cannot be counted keeps the browser's sum and gets a note for the manager.
 */
export const priceOrder = async (order: TCartOrder, promo: IPromocode | null) => {
  const lines = await Promise.all(order.items.map(priceItem));
  const freeShipping = promo?.mechanic === "freeShipping";
  const ratio = promo && !freeShipping ? promo.discount_ratio : 1;

  const total = lines.reduce((sum, line) => sum + line.item.item_price, 0);
  // The site rounds the discount once over the whole order.
  const discounted = ratio === 1
    ? total
    : Math.round(lines.reduce((sum, line) => sum + line.item.item_price * (covers(promo, line.product) ? ratio : 1), 0));
  const delivery = order.isShipping && !freeShipping ? await priceDelivery(order, lines, total) : { price: 0, notes: [] };

  const seen = amount(order.order_discounted_price) + (order.isShipping ? amount(order.shipping_price) : 0);
  const counted = discounted + (delivery.price ?? 0);
  return {
    items: lines.map((line) => line.item),
    total,
    discounted,
    shipping: delivery.price,
    notes: [
      ...lines.flatMap((line) => line.notes),
      ...delivery.notes,
      ...(seen === counted ? [] : [`Сумма не совпала: на сайте клиент видел ${rub(seen)}, сервер насчитал ${rub(counted)}`]),
    ],
  };
};

type TLine = Awaited<ReturnType<typeof priceItem>>;

/** `lines`, `sides` and `method` are filled only by the site server for print orders: from the browser they are dropped. */
const priceItem = async ({ lines: _lines, sides: _sides, method: _method, ...item }: TItem) => {
  const qtyAll = quantity(item);
  const product = mongoose.isValidObjectId(item._id) ? await Product.findById(String(item._id)).lean() : null;
  // The site does not sell a product without a price either.
  if (!product || !(Number(product.price) > 0)) {
    return {
      product: null,
      item: { ...item, qtyAll, item_price: amount(item.item_price) },
      notes: [`Товара «${item.name}» нет в каталоге или у него нет цены, она взята с сайта`],
    };
  }
  const name = String(product.name);
  const printPrice = amount(item.printPrice);
  const sizes = (item.qty ?? []).filter((size) => Number(size.userQty) > 0);
  return {
    product,
    item: {
      ...item,
      name,
      color: String(product.color),
      type: String(product.type),
      textile: `${name}${sizes.map((size) => `,размер:${size.name}`).join("")}.`,
      qtyAll,
      printPrice,
      item_price: Number(product.price) * qtyAll + printPrice,
    },
    notes: hasPrint(item) ? [`Сервер не пересчитал цену печати на «${name}», она взята с сайта`] : [],
  };
};

/** The print price comes from the browser and may be sent as zero: any trace of a print counts. */
const hasPrint = (item: TItem): boolean =>
  Number(item.printPrice) > 0 || Boolean(item.prints?.length)
  || [item.front_print, item.back_print, item.lsleeve_print, item.rsleeve_print].some(Boolean);

/** The sizes are what gets packed, so the quantity is their sum. A negative one would lower the total of the order. */
const quantity = ({ qty, qtyAll }: TItem): number => {
  const counts = (qty?.length ? qty.map((size) => size.userQty ?? 0) : [qtyAll]).map(Number);
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) throw ServerError.error400("Некорректное количество");
  return counts.reduce((sum, n) => sum + n, 0);
};

const covers = (promo: IPromocode | null, product: TLine["product"]): boolean =>
  !promo?.discounted_item || promo.discounted_item === "all"
  || (product !== null && [product.type, product._id, product.slug].map(String).includes(promo.discounted_item));

/** null: the manager calculates the delivery, as when CDEK gave the site no price. */
const priceDelivery = async (order: TCartOrder, lines: TLine[], total: number): Promise<{ price: number | null; notes: string[] }> => {
  if (order.shipping_price === null) return { price: null, notes: [] };
  const price = await cdekPrice(order.shipping_city?.code, lines, total);
  return price !== null
    ? { price, notes: [] }
    : { price: amount(order.shipping_price) || null, notes: ["СДЭК не ответил или не хватило данных: доставку сервер не пересчитал"] };
};

/** The same request the checkout sends: tariff 138 from Saint Petersburg, insured for the price without the discount. */
const cdekPrice = async (cityCode: unknown, lines: TLine[], total: number): Promise<number | null> => {
  const url = (process.env.CDEK_CALCULATE_DELIVERY ?? "").trim();
  if (!url || !cityCode || lines.some((line) => !line.product)) return null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getCdekToken()}` },
      body: JSON.stringify({
        tariff_code: "138",
        from_location: { code: "137" },
        to_location: { code: String(cityCode) },
        services: [{ code: "INSURANCE", parameter: String(total) }],
        packages: lines.map((line) => ({ weight: Number(line.product?.shippingParams?.weight) * line.item.qtyAll })),
      }),
      timeout: CDEK_TIMEOUT_MS,
    });
    const { total_sum } = (await res.json()) as { total_sum?: number };
    return total_sum && total_sum > 0 ? Math.round(total_sum / ACQUIRE_RATIO) : null;
  } catch (error) {
    console.error("CDEK price of an order failed:", (error as Error).name);
    return null;
  }
};

/** A sum from the browser: anything but a positive number is zero. */
const amount = (value: unknown): number => (typeof value === "number" && value > 0 ? value : 0);

const rub = (n: number) => `${n.toLocaleString("ru-RU")} ₽`;
