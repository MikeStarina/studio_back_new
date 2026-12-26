import { IMailOrderdata } from "types/orders";
import { PUBLIC_API_URL } from "../config";
import { emailLayout, esc, rub, HEAD, INK, LIME, SURFACE, LINE, MUTED } from "./emailLayout";

type TOrderItem = IMailOrderdata["order_details"][number];

const SIDES = [
  { key: "front_print", label: "Грудь", short: "грудь" },
  { key: "back_print", label: "Спина", short: "спина" },
  { key: "lsleeve_print", label: "Л.&nbsp;рукав", short: "л.&nbsp;рукав" },
  { key: "rsleeve_print", label: "П.&nbsp;рукав", short: "п.&nbsp;рукав" },
] as const;

export const toAbsoluteUrl = (url: unknown) => {
  const trimmed = typeof url === "string" ? url.trim() : "";
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${PUBLIC_API_URL}${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
};

/* Старые заказы описывают печать строкой: «Файл: <url>, Превью: <url>; Размер: <размер> см. ...». */
const getPreview = (str: string) => toAbsoluteUrl(/Превью:\s*(.*?);\s*Размер/.exec(str)?.[1]);
const getPrintFile = (str: string) => toAbsoluteUrl(/Файл:\s*(.*?),\s*Превью:/.exec(str)?.[1]);
const getPrintSize = (str: string) => /Размер:\s*(.*?см)\./.exec(str)?.[1] ?? "";

const fileButton = (href: string, label: string) =>
  `<a href="${esc(href)}" target="_blank" style="display:inline-block;background:${LIME};color:${INK};border-radius:999px;padding:8px 16px;font-size:13px;line-height:16px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;text-decoration:none;white-space:nowrap;">${label}</a>`;

const detail = (label: string, value: string) =>
  `<div style="margin-top:4px;font-size:14px;line-height:20px;color:${INK};"><span style="color:${MUTED};">${label}:</span> ${value}</div>`;

const sizesText = (qty: TOrderItem["qty"]) =>
  qty
    .filter((size) => size.userQty > 0)
    .map((size) => `${esc(size.name)}&nbsp;—&nbsp;${size.userQty}&nbsp;шт`)
    .join(", ");

const legacyPrints = (item: TOrderItem) => {
  const sides = SIDES.map((side) => ({ ...side, str: item[side.key] || "" }))
    .map((side) => ({ ...side, preview: getPreview(side.str), file: getPrintFile(side.str) }))
    .filter((side) => side.preview || side.file);
  if (!sides.length) return "";
  const printing = sides.map((side) => [side.short, esc(getPrintSize(side.str))].filter(Boolean).join(" ")).join(", ");
  const tiles = sides
    .map(
      (side) => `<div style="display:inline-block;vertical-align:top;width:120px;margin:12px 8px 0 0;">
        ${side.preview ? `<img src="${esc(side.preview)}" width="120" height="120" alt="${side.label}" style="display:block;width:120px;height:120px;border:0;border-radius:12px;background:${SURFACE};object-fit:contain;">` : ""}
        ${side.file ? `<div style="margin-top:8px;">${fileButton(side.file, side.label)}</div>` : ""}
      </div>`
    )
    .join("");
  return `${detail("Печать", printing)}<div style="font-size:0;line-height:0;">${tiles}</div>`;
};

const freePrints = (prints: NonNullable<TOrderItem["prints"]>) =>
  prints
    .map(
      (print, i) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;">
        <tr>
          <td valign="middle" style="font-size:14px;line-height:20px;color:${INK};"><span style="color:${MUTED};">Принт ${i + 1}:</span> ${esc([print.format, print.size].filter(Boolean).join(", "))}</td>
          ${print.file ? `<td align="right" valign="middle" style="padding-left:12px;">${fileButton(toAbsoluteUrl(print.file), "Файл")}</td>` : ""}
        </tr>
      </table>`
    )
    .join("");

const itemRow = (item: TOrderItem, index: number) => {
  const sizes = sizesText(item.qty);
  const prints = item.isForPrinting
    ? Array.isArray(item.prints) && item.prints.length
      ? freePrints(item.prints)
      : legacyPrints(item)
    : "";
  return `<tr><td style="padding:20px 0;border-bottom:1px solid ${LINE};">
    <div style="font-size:17px;line-height:23px;font-weight:700;color:${INK};"><span style="color:${MUTED};">${index + 1}.</span> ${esc(item.name)}</div>
    ${detail("Количество", `${item.qtyAll}&nbsp;шт`)}
    ${sizes ? detail("Размеры", sizes) : ""}
    ${prints}
  </td></tr>`;
};

const factRow = (label: string, value: string) => `<tr>
  <td class="stack" valign="top" width="140" style="width:140px;padding:6px 0;font-size:14px;line-height:20px;color:${MUTED};">${label}</td>
  <td class="stack-r" valign="top" style="padding:6px 0 6px 12px;font-size:15px;line-height:21px;color:${INK};">${value}</td>
</tr>`;

const sumRow = (label: string, value: string, strong = false) => `<tr>
  <td style="padding:12px 0;border-bottom:1px solid ${LINE};font-size:15px;line-height:21px;color:${INK};${strong ? "font-weight:700;" : ""}">${label}</td>
  <td align="right" style="padding:12px 0 12px 16px;border-bottom:1px solid ${LINE};font-size:${strong ? 20 : 15}px;line-height:21px;color:${INK};white-space:nowrap;${strong ? "font-weight:900;" : ""}">${value}</td>
</tr>`;

type TStaffNote = { title: string; lead: string };

/** Письмо о заказе. Без `staff` — покупателю; со `staff` — сотрудникам: свой заголовок и текст, без блока контактов. */
export const orderClientTemplate = (data: IMailOrderdata, staff?: TStaffNote) => {
  const {
    owner_name,
    owner_phone,
    owner_email,
    isShipping,
    shipping_city,
    shipping_point,
    total_price,
    promocode,
    discounted_price,
    order_details,
  } = data;
  const hasPromo = Boolean(promocode?.name);
  const paidShipping = isShipping && promocode?.mechanic !== "freeShipping";
  const shipping_price = Number(data.shipping_price) || 0;
  // CDEK gave no price at the checkout: a zero would read as a free delivery.
  const priceUnknown = paidShipping && data.shipping_price === null;
  const address = isShipping
    ? [
      shipping_city?.city,
      shipping_point?.code && `пункт СДЭК ${shipping_point.code}`,
      // The point name is "code, city, street": only when there is no address.
      shipping_point?.location?.address || shipping_point?.name,
    ].filter(Boolean).map(esc).join(", ")
    : "";

  const body = `
  <tr><td class="px" style="padding:0 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${INK};border-radius:24px;">
      <tr><td class="card" style="padding:40px 40px 36px;color:#ffffff;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td width="44" height="44" align="center" valign="middle" style="width:44px;height:44px;border-radius:22px;background:${LIME};color:${INK};font-size:24px;line-height:44px;font-weight:700;">&#10003;</td>
        </tr></table>
        <h1 class="h1" style="margin:24px 0 0;${HEAD}font-size:40px;line-height:42px;color:#ffffff;">${staff ? esc(staff.title) : "Спасибо за&nbsp;заказ!"}</h1>
        <p style="margin:16px 0 0;font-size:17px;line-height:25px;color:#ffffff;">${staff ? esc(staff.lead) : "Мы скоро свяжемся с&nbsp;тобой, чтобы подтвердить детали принтов и&nbsp;сроки выполнения заказа."}</p>
      </td></tr>
    </table>
  </td></tr>

  <tr><td class="px" style="padding:40px 32px 0;">
    <h2 style="margin:0;${HEAD}font-size:24px;line-height:28px;color:${INK};">${staff ? "В&nbsp;заказе" : "В&nbsp;твоём заказе"}</h2>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${order_details.map(itemRow).join("")}</table>
  </td></tr>

  <tr><td class="px" style="padding:8px 32px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      ${sumRow("Стоимость заказа", rub(total_price), (!paidShipping || priceUnknown) && !hasPromo)}
      ${paidShipping ? sumRow("Доставка", priceUnknown ? "рассчитает менеджер" : rub(shipping_price)) : ""}
      ${paidShipping && !priceUnknown ? sumRow("Полная стоимость", rub(total_price + shipping_price), !hasPromo) : ""}
      ${hasPromo ? sumRow("Промокод", esc(promocode.name)) : ""}
      ${hasPromo ? sumRow("Стоимость со&nbsp;скидкой", rub(discounted_price), !paidShipping || priceUnknown) : ""}
      ${hasPromo && paidShipping && !priceUnknown ? sumRow("Итого с&nbsp;доставкой", rub(discounted_price + shipping_price), true) : ""}
    </table>
  </td></tr>

  <tr><td class="px" style="padding:32px 16px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${SURFACE};border-radius:20px;">
      <tr><td style="padding:24px 24px 18px;">
        <p style="margin:0 0 8px;${HEAD}font-size:18px;line-height:22px;color:${INK};">Данные заказа</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          ${factRow("Имя", esc(owner_name))}
          ${factRow("Телефон", `<span style="white-space:nowrap;">${esc(owner_phone)}</span>`)}
          ${factRow("Почта", esc(owner_email))}
          ${factRow("Получение", isShipping ? "Доставка СДЭК до&nbsp;пункта выдачи" : "Самовывоз из&nbsp;студии")}
          ${isShipping ? factRow(shipping_point?.code ? "Адрес пункта" : "Город", address) : ""}
        </table>
      </td></tr>
    </table>
  </td></tr>`;

  const names = order_details.map((item) => item.name).join(", ");
  return emailLayout({
    title: staff ? staff.title : "Спасибо за заказ",
    preheader: staff ? `${owner_name}: ${names}.` : `В твоём заказе: ${names}.`,
    body,
    note: staff ? "Письмо для сотрудников: копия заказа с&nbsp;сайта studio.pnhd.ru." : "Письмо пришло после заказа на&nbsp;studio.pnhd.ru.",
    contacts: !staff,
  });
};
