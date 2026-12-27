import type { IOrder } from "../models/order";
import { esc } from "../template/emailLayout";
import { utmDealFields } from "./utm";

/** Fields of the Studio funnel deal. The site server fills the same ones for constructor orders. */
const CRM = {
  orderNumber: "UF_CRM_1700558521016",
  roistatVisit: "UF_CRM_1721128589",
  project: { field: "UF_CRM_6A7B1BE7505A0", studio: "2256" },
  page: { field: "UF_CRM_DEAL_URL_PAGE", cart: "2506" },
  category: "52",
};

type Deal = { order: IOrder & { _id: unknown }; contactId: unknown; managerId: number; telegram: string; utm: unknown; notes: string[] };

/** Query of crm.deal.add for a catalog cart order: everything the manager needs is in the deal, not only in the admin. */
export const orderDealQuery = ({ order, contactId, managerId, telegram, utm, notes }: Deal): string => {
  const fields: Record<string, string> = {
    TITLE: `Новый заказ с сайта${order.order_number ? ` № ${order.order_number}` : ""}`,
    ...(contactId ? { CONTACT_ID: String(contactId) } : {}),
    COMMENTS: dealText(order, telegram, notes),
    OPPORTUNITY: String(orderSum(order)),
    ...(order.order_number ? { [CRM.orderNumber]: order.order_number } : {}),
    [CRM.roistatVisit]: String(order.roistat ?? ""),
    ...utmDealFields(utm),
    [CRM.project.field]: CRM.project.studio,
    [CRM.page.field]: CRM.page.cart,
    CATEGORY_ID: CRM.category,
    ASSIGNED_BY_ID: String(managerId),
  };
  return Object.entries(fields).map(([name, value]) => `FIELDS[${name}]=${encodeURIComponent(value)}`).join("&");
};

const orderSum = (order: IOrder) => order.discounted_price + (order.isShipping ? order.shipping_price ?? 0 : 0);

const priceUnknown = (order: IOrder) => order.isShipping && order.shipping_price === null;

const rub = (n: number) => `${(Number(n) || 0).toLocaleString("ru-RU")} ₽`;

/** COMMENTS is HTML: the customer's text is escaped, sections are separated by an empty line. */
const dealText = (order: IOrder & { _id: unknown }, telegram: string, notes: string[]): string => {
  const items = order.order_details;
  const qty = items.reduce((sum, item) => sum + item.qtyAll, 0);
  // The site adds the Telegram to the name for the mail; here it has its own line.
  const name = telegram ? order.owner_name.replace(` · ${telegram}`, "") : order.owner_name;
  return [
    { title: "", lines: [`Заказ${order.order_number ? ` № ${order.order_number}` : ""} из корзины сайта`] },
    ...items.map((item, i) => ({
      title: items.length > 1 ? `Изделие ${i + 1} из ${items.length}` : "Изделие",
      lines: itemLines(item),
    })),
    {
      title: `Итого${priceUnknown(order) ? " без доставки" : ""}: ${qty} шт, ${rub(orderSum(order))}`,
      lines: [promocodeLine(order), order.isShipping ? `Доставка: ${priceUnknown(order) ? "СДЭК не посчитал, рассчитай и сообщи клиенту" : rub(order.shipping_price ?? 0)}` : ""],
    },
    ...(notes.length ? [{ title: "Проверь цену до счёта", lines: notes }] : []),
    {
      title: "Клиент",
      lines: [
        name,
        [order.owner_phone, order.owner_email].filter(Boolean).join(", "),
        telegram && `Telegram: ${telegram}, https://t.me/${telegram.slice(1)}`,
        `Получение: ${order.isShipping ? deliveryText(order) : "самовывоз из студии"}`,
      ],
    },
    { title: "", lines: [`В админке: ${order._id}`] },
  ]
    .map(({ title, lines }) => [title && `<b>${esc(title)}</b>`, ...lines.map(esc)].filter(Boolean).join("<br>"))
    .join("<br><br>");
};

const itemLines = (item: IOrder["order_details"][number]): string[] => [
  item.name,
  item.color && `Цвет: ${item.color}`,
  `Размеры: ${item.qty.filter((size) => size.userQty > 0).map((size) => `${size.name} — ${size.userQty} шт`).join(", ")}`,
  ...(item.prints ?? []).map((print, i) => `Принт ${i + 1}: ${[print.format, print.size, print.file].filter(Boolean).join(", ")}`),
  `Сумма: ${rub(item.item_price)}${item.printPrice > 0 ? `, из них печать ${rub(item.printPrice)}` : ""}`,
];

const promocodeLine = ({ promocode, discounted_price, total_price }: IOrder): string => {
  if (!promocode?.name) return "";
  return promocode.mechanic === "freeShipping"
    ? `Промокод ${promocode.name}: бесплатная доставка`
    : `Промокод ${promocode.name}: ${rub(discounted_price)} вместо ${rub(total_price)}`;
};

// A CDEK point name is "code, city, street" and repeats the line: used only without an address.
const deliveryText = ({ shipping_city, shipping_point }: IOrder): string => [
  "доставка",
  shipping_city?.city,
  shipping_point?.code && `пункт СДЭК ${shipping_point.code}`,
  shipping_point?.location?.address || shipping_point?.name,
].filter(Boolean).join(", ");
