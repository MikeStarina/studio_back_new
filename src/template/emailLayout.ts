/*
 * Общий каркас писем в стиле studio.pnhd.ru. Почтовые программы не понимают CSS-переменные,
 * поэтому цвета и размеры — значениями токенов сайта (src/styles/tokens.css фронта).
 * Вёрстка таблицами и стилями в атрибутах: так письмо одинаково выглядит в Gmail, Яндекс Почте, Mail.ru и Outlook.
 * Тёмную тему письмо не поддерживает (color-scheme: light only): Apple Mail и Outlook оставляют его светлым,
 * а логотип лежит на белой подложке-градиенте: приложения Gmail в тёмной теме перекрашивают цвет фона, но не градиент.
 *
 * Шрифт сайта (Roboto Condensed) подключается ссылкой на Google Fonts. Её понимают Apple Mail на Mac и iPhone;
 * Gmail, Outlook, Mail.ru и большинство других почт подключённые шрифты вырезают и показывают Arial.
 * Сжатый Arial Narrow в запасе не держим: на iPhone его нет, а на Mac он выглядит грубо с жирностью 900.
 * Ссылка скрыта от Outlook для Windows: при подключённом шрифте он сбивается на Times New Roman.
 */
export const INK = "#050505";
export const LIME = "#b4fb53";
export const SURFACE = "#f4f4f4";
export const LINE = "#cfcfcf";
export const MUTED = "#8a8a84";
export const FONT = "'Roboto Condensed',Arial,Helvetica,sans-serif";
const FONT_CSS = "https://fonts.googleapis.com/css2?family=Roboto+Condensed:wght@400;700;900&amp;display=swap";
export const HEAD = `font-family:${FONT};font-weight:900;text-transform:uppercase;letter-spacing:0.01em;`;

export const SITE = "https://studio.pnhd.ru";
const LOGO = `${SITE}/brand/logo-email.png`;
const PHONE = "+7 931 356-65-52";
const PHONE_HREF = "tel:+79313566552";
const EMAIL = "studio@pnhd.ru";

export const esc = (s: string | number | undefined | null): string =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const rub = (n: number): string =>
  `${(Number(n) || 0).toLocaleString("ru-RU", { maximumFractionDigits: 2 }).replace(/\s/g, "&nbsp;")}&nbsp;₽`;

/*
 * В Roboto Condensed неразрывный пробел шире обычного, и в капсе это заметно.
 * Поэтому связки «слово&nbsp;слово» выводим обычным пробелом внутри white-space:nowrap.
 * Меняем только текст между тегами: атрибуты (alt, href) остаются как есть.
 */
const tie = (html: string) =>
  html
    .split(/(<[^>]+>)/)
    .map((part) =>
      part.startsWith("<")
        ? part
        : part.replace(/[^\s]+(?:&nbsp;[^\s]+)+/g, (chain) => `<span style="white-space:nowrap;">${chain.replace(/&nbsp;/g, " ")}</span>`)
    )
    .join("");

type TLayout = { title: string; preheader: string; body: string; note: string; contacts?: boolean };

/** Страница письма: логотип, содержимое, блок «Есть вопрос?» и подвал. */
export const emailLayout = ({ title, preheader, body, note, contacts = true }: TLayout): string => tie(`<!DOCTYPE html>
<html lang="ru" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, address=no, email=no">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${esc(title)}</title>
<!--[if !mso]><!--><link href="${FONT_CSS}" rel="stylesheet" type="text/css"><!--<![endif]-->
<style>
  :root { color-scheme: light only; supported-color-schemes: light only; }
  a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; }
  @media (max-width: 620px) {
    .px { padding-left: 20px !important; padding-right: 20px !important; }
    .card { padding: 28px 20px !important; border-radius: 20px !important; }
    .h1 { font-size: 28px !important; line-height: 30px !important; }
    .code { font-size: 40px !important; letter-spacing: 8px !important; }
    .stack { display: block !important; width: 100% !important; padding-bottom: 0 !important; }
    .stack-r { display: block !important; width: 100% !important; text-align: left !important; padding-left: 0 !important; padding-top: 2px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:#ffffff;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;">
<tr><td align="center" style="padding:24px 0 40px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;font-family:${FONT};color:${INK};">

  <tr><td class="px" style="padding:8px 32px 24px;">
    <a href="${SITE}" style="display:inline-block;text-decoration:none;background:#ffffff;background-image:linear-gradient(#ffffff,#ffffff);border-radius:8px;padding:6px 8px;margin:-6px -8px;"><img src="${LOGO}" width="220" height="32" alt="Пинхэд Студия" style="display:block;border:0;width:220px;height:auto;"></a>
  </td></tr>

${body}

${contacts ? `  <tr><td class="px" style="padding:40px 16px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${SURFACE};border-radius:20px;">
      <tr><td style="padding:24px 24px 26px;">
        <p style="margin:0;${HEAD}font-size:18px;line-height:22px;color:${INK};">Есть вопрос?</p>
        <p style="margin:8px 0 0;font-size:16px;line-height:24px;color:${INK};">
          <a href="${PHONE_HREF}" style="color:${INK};font-weight:700;text-decoration:none;white-space:nowrap;">${PHONE}</a><br>
          <a href="mailto:${EMAIL}" style="color:${INK};text-decoration:underline;">${EMAIL}</a>
        </p>
        <p style="margin:6px 0 0;font-size:13px;line-height:19px;color:${MUTED};">Работаем ежедневно с&nbsp;10:00 до&nbsp;20:00</p>
      </td></tr>
    </table>
  </td></tr>` : ""}

  <tr><td class="px" style="padding:28px 32px 0;font-size:12px;line-height:18px;color:${MUTED};">
    ${note}<br>
    Пинхэд Студия, <a href="${SITE}" style="color:${MUTED};">studio.pnhd.ru</a>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`);
