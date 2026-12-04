import { TOtpPurpose } from "../models/otp";
import { OTP_TTL_MINUTES } from "../config";
import { emailLayout, HEAD, INK, LIME, SURFACE, MUTED, FONT } from "./emailLayout";

const titleByPurpose: Record<TOtpPurpose, string> = {
  register: "Подтверди почту",
  reset: "Восстановление пароля",
  change: "Смена пароля",
};

const leadTextByPurpose: Record<TOtpPurpose, string> = {
  register:
    "Спасибо за&nbsp;регистрацию в&nbsp;Пинхэд Студии! Введи этот код на&nbsp;сайте, чтобы подтвердить почту.",
  reset:
    "Пришёл запрос на&nbsp;восстановление пароля. Введи этот код на&nbsp;сайте, чтобы задать новый пароль.",
  change:
    "Пришёл запрос на&nbsp;смену пароля. Введи этот код на&nbsp;сайте, чтобы подтвердить её.",
};

const minutes = (n: number) => {
  const tail =
    n % 10 === 1 && n % 100 !== 11
      ? "минуту"
      : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)
        ? "минуты"
        : "минут";
  return `${n}&nbsp;${tail}`;
};

export const otpTemplate = (code: string, purpose: TOtpPurpose): string => {
  const title = titleByPurpose[purpose];
  const body = `
  <tr><td class="px" style="padding:0 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${SURFACE};border-radius:24px;">
      <tr><td class="card" style="padding:40px 40px 36px;color:${INK};">
        <h1 class="h1" style="margin:0;${HEAD}font-size:40px;line-height:42px;color:${INK};">${title}</h1>
        <p style="margin:16px 0 0;font-size:17px;line-height:25px;color:${INK};">${leadTextByPurpose[purpose]}</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0;">
          <tr><td class="code" style="background:${LIME};border-radius:16px;padding:16px 18px 16px 28px;font-family:${FONT};font-size:48px;line-height:52px;font-weight:900;letter-spacing:10px;color:${INK};">${code}</td></tr>
        </table>
        <p style="margin:20px 0 0;font-size:14px;line-height:21px;color:${MUTED};">Код действует ${minutes(OTP_TTL_MINUTES)}. Никому его не&nbsp;сообщай, даже нам.</p>
      </td></tr>
    </table>
  </td></tr>`;

  return emailLayout({
    title,
    preheader: `Код подтверждения внутри письма. Действует ${OTP_TTL_MINUTES} мин.`,
    body,
    note: "Если код просил не&nbsp;ты, просто не&nbsp;обращай внимания на&nbsp;письмо: без кода ничего не&nbsp;изменится.",
  });
};
