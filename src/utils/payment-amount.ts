import fetch from "node-fetch";
import Product from "../models/product";
import { IOrder } from "../models/order";
import { ReceiptItem } from "./tbank";
import { getCdekToken } from "./cdek-token";

/** The site adds the acquiring fee to the CDEK price (ACQUIRE_RATIO on the site); the check repeats it. */
const ACQUIRE_RATIO = 0.965;

type Line = { name: string; qty: number; kopecks: number; object: ReceiptItem["PaymentObject"] };

export type TOrderAmount = { kopecks: number; lines: Line[] };

/**
 * What the customer pays online for one order, counted on the server, or null when the server cannot vouch for it:
 * the manager then sends the bill by hand.
 * - Print orders come from the site server, which prices them itself (adr/0001): their total is taken as it is.
 *   Their delivery is priced by the manager and is not paid online.
 * - Catalog orders were priced in the browser: goods, promocode and CDEK delivery are counted again here
 *   and must match what the customer saw.
 */
export const orderAmount = async (order: IOrder): Promise<TOrderAmount | null> =>
  order.source === "constructor" ? printOrderAmount(order) : catalogOrderAmount(order);

const printOrderAmount = (order: IOrder): TOrderAmount | null => {
  const total = Number(order.discounted_price);
  if (!Number.isFinite(total) || total <= 0) return null;
  const details = order.order_details ?? [];
  const lines = details.map((item) => ({
    name: `${item.name} с печатью`,
    qty: Math.max(1, Number(item.qtyAll) || 1),
    kopecks: Math.round((Number(item.item_price) || 0) * 100),
    object: "commodity" as const,
  }));
  return { kopecks: Math.round(total * 100), lines: fitLines(lines, Math.round(total * 100), `Заказ ${order.order_number ?? ""}`.trim()) };
};

const catalogOrderAmount = async (order: IOrder): Promise<TOrderAmount | null> => {
  const details = order.order_details ?? [];
  if (!details.length || details.some((item) => Number(item.printPrice) > 0)) return null;

  const products = await Promise.all(details.map((item) => Product.findById(String(item._id)).lean().catch(() => null)));
  if (products.some((p) => !p || !(Number(p.price) > 0))) return null;

  const promo = order.promocode;
  const freeShipping = Boolean(promo?.name) && promo.mechanic === "freeShipping";
  const ratio = promo?.name && !freeShipping ? Number(promo.discount_ratio) : 1;
  const priced = details.map((item, i) => {
    const product = products[i]!;
    // Sizes chosen by the customer are kept in `qty` with userQty; qtyAll is their sum and must agree with it.
    const bySizes = (item.qty ?? []).reduce((sum, size) => sum + (Number(size.userQty) || 0), 0);
    const qty = Number(item.qtyAll) === bySizes || !(item.qty ?? []).length ? Number(item.qtyAll) : -1;
    const covered = !promo?.discounted_item || promo.discounted_item === "all"
      || [product.type, String(product._id), product.slug].map(String).includes(promo.discounted_item);
    const full = Number(product.price) * qty;
    return { product, qty, full, discounted: covered ? full * ratio : full };
  });
  if (priced.some((p) => p.qty <= 0 || !Number.isInteger(p.qty))) return null;

  const fullTotal = priced.reduce((sum, p) => sum + p.full, 0);
  // The site rounds the discount once over the whole order (orderPricing).
  const goods = ratio === 1 ? fullTotal : Math.round(priced.reduce((sum, p) => sum + p.discounted, 0));
  if (goods !== Number(order.discounted_price)) return null;

  const delivery = order.isShipping && !freeShipping ? await cdekDelivery(order, priced, fullTotal) : 0;
  if (delivery === null || delivery !== Math.round(Number(order.shipping_price) || 0)) return null;

  const goodsLines = fitLines(
    priced.map((p) => ({ name: String(p.product.name), qty: p.qty, kopecks: Math.round(p.discounted * 100), object: "commodity" as const })),
    goods * 100,
    "Товары"
  );
  const deliveryLines: Line[] = delivery ? [{ name: "Доставка СДЭК", qty: 1, kopecks: delivery * 100, object: "service" }] : [];
  return { kopecks: (goods + delivery) * 100, lines: [...goodsLines, ...deliveryLines] };
};

/** The same CDEK request the checkout sends: tariff 138 from Saint Petersburg, insured for the full price. */
const cdekDelivery = async (
  order: IOrder,
  priced: Array<{ product: { shippingParams?: { weight?: unknown } }; qty: number }>,
  fullTotal: number
): Promise<number | null> => {
  const url = process.env.CDEK_CALCULATE_DELIVERY ?? "";
  const cityCode = order.shipping_city?.code;
  if (!url || !cityCode) return null;
  try {
    const res = await fetch(url.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getCdekToken()}` },
      body: JSON.stringify({
        tariff_code: "138",
        from_location: { code: "137" },
        to_location: { code: String(cityCode) },
        services: [{ code: "INSURANCE", parameter: String(fullTotal) }],
        packages: priced.map((p) => ({ weight: (Number(p.product.shippingParams?.weight) || 0) * p.qty })),
      }),
      timeout: 10_000,
    });
    const data = (await res.json()) as { total_sum?: number };
    return typeof data.total_sum === "number" && data.total_sum > 0 ? Math.round(data.total_sum / ACQUIRE_RATIO) : null;
  } catch {
    return null;
  }
};

/**
 * Receipt lines that add up to the total exactly: rounding is put on the last line,
 * and stored line totals that do not match the order total are scaled to it.
 */
const fitLines = (lines: Line[], total: number, fallbackName: string): Line[] => {
  const sum = lines.reduce((s, l) => s + l.kopecks, 0);
  if (!lines.length || sum <= 0) return [{ name: fallbackName, qty: 1, kopecks: total, object: "commodity" }];
  const scaled = lines.map((l) => ({ ...l, kopecks: sum === total ? l.kopecks : Math.round((l.kopecks * total) / sum) }));
  scaled[scaled.length - 1].kopecks += total - scaled.reduce((s, l) => s + l.kopecks, 0);
  return scaled;
};

/**
 * Bank receipt items. The bank needs Amount = Price × Quantity, so a line whose total does not divide by its quantity
 * becomes two: all units but one at the lower price, and the last one carrying the remainder.
 */
export const receiptItems = (lines: Line[], tax: string, ffd12: boolean): ReceiptItem[] =>
  lines.flatMap((line) => {
    const unit = Math.floor(line.kopecks / line.qty);
    const rest = line.kopecks - unit * line.qty;
    const item = (qty: number, price: number): ReceiptItem => ({
      Name: line.name.slice(0, 128),
      Price: price,
      Quantity: qty,
      Amount: price * qty,
      Tax: tax,
      PaymentMethod: "full_prepayment",
      PaymentObject: line.object,
      ...(ffd12 ? { MeasurementUnit: "шт" } : {}),
    });
    return rest === 0 || line.qty === 1
      ? [item(line.qty, line.kopecks / line.qty)]
      : [item(line.qty - 1, unit), item(1, unit + rest)];
  });
