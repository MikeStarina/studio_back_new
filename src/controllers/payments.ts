import { randomBytes, timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import Order, { IOrder } from "../models/order";
import Payment, { IPayment, TPaymentStatus } from "../models/payment";
import ServerError from "../utils/server-error-class";
import { FRONTEND_URL, PUBLIC_API_URL } from "../config";
import { orderAmount, receiptItems } from "../utils/payment-amount";
import { tbankCancel, tbankConfigured, tbankDate, tbankGetState, tbankInit, tbankTerminalKey, tbankTokenValid } from "../utils/tbank";
import { bitrixFetch } from "../utils/bitrix";
import { sendMail } from "../utils/mailer";

/**
 * Online payment of site orders: T-Bank acquiring, SBP only (private ADR 0002).
 * Off until PAYMENT_ENABLED=1 and the terminal keys, taxation and VAT are set: orders are then taken as before.
 */
const TAXATION = process.env.TBANK_TAXATION ?? "";
const VAT = process.env.TBANK_VAT ?? "";
const FFD_12 = (process.env.TBANK_FFD ?? "1.2") === "1.2";
const paymentEnabled = () => process.env.PAYMENT_ENABLED === "1" && tbankConfigured() && Boolean(TAXATION && VAT);

/** How long the payment link lives; a new one is made by "pay again". */
const LINK_HOURS = 24;
/** A payment page that is still waiting asks the bank itself after this long, in case a notice was lost. */
const CHECK_AFTER_MS = Number(process.env.PAYMENT_CHECK_AFTER_MS) || 30_000;
const MAX_ATTEMPTS = 10;
/** Order field with the ST number in Bitrix deals: both the site server and this API fill it. */
const DEAL_NUMBER_FIELD = "UF_CRM_1700558521016";

type TSavedPayment = mongoose.HydratedDocument<IPayment>;
type TSavedOrder = mongoose.HydratedDocument<IOrder>;

export const getPaymentConfig = (_req: Request, res: Response) => res.send({ enabled: paymentEnabled() });

/**
 * Payment of one checkout: `orders` are its ST numbers or, for a catalog order without a number, its id.
 * The answer always lets the customer go on: "unavailable" means the order is taken and the manager bills it.
 */
export const createPayment = async (req: Request, res: Response, next: NextFunction) => {
  const refs: unknown = req.body?.orders;
  if (!Array.isArray(refs) || !refs.length || refs.length > 5 || !refs.every((r) => typeof r === "string" && r.length <= 40)) {
    return next(ServerError.error400("Укажите номера заказов"));
  }
  if (!paymentEnabled()) return res.send({ status: "unavailable", reason: "disabled" });

  try {
    const found = await Promise.all((refs as string[]).map(findOrder));
    if (found.some((o) => !o)) return res.status(409).send({ reason: "not_ready" });
    const orders = [...new Map((found as TSavedOrder[]).map((o) => [String(o._id), o])).values()];

    const existing = await Payment.findOne({ orders: { $all: orders.map((o) => o._id), $size: orders.length } }).sort({ createdAt: -1 });
    if (existing?.status === "paid") return res.send({ status: "paid", id: existing.id, key: existing.key });
    if (existing?.status === "awaiting" && current(existing).expiresAt > new Date()) {
      return res.send(awaitingAnswer(existing));
    }
    if (existing && ["failed", "expired", "awaiting"].includes(existing.status)) {
      return res.send(await startAttempt(existing, orders));
    }
    // Cancelled or refunded by the manager: the customer is not offered to pay again on their own.
    if (existing) return res.send({ status: "unavailable", reason: "closed" });

    const amounts = await Promise.all(orders.map((o) => orderAmount(o)));
    const total = amounts.reduce((sum, a) => sum + (a?.kopecks ?? 0), 0);
    // The bank takes SBP payments from 10 rubles.
    if (amounts.some((a) => !a) || total < 1000) {
      await noteUnpriced(orders);
      return res.send({ status: "unavailable", reason: "unpriced" });
    }

    const payment = new Payment({
      orders: orders.map((o) => o._id),
      numbers: orders.map((o) => o.order_number).filter(Boolean),
      amount: total,
      items: receiptItems(amounts.flatMap((a) => a!.lines), VAT, FFD_12),
      status: "awaiting",
      key: randomBytes(16).toString("hex"),
      attempts: [],
      notices: [],
    });
    return res.send(await startAttempt(payment, orders));
  } catch (err) {
    return next(err instanceof ServerError ? err : ServerError.error500());
  }
};

export const getPayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payment = await byLink(req);
    if (payment.status === "awaiting") await checkWithBank(payment);
    const fresh = (await Payment.findById(payment._id))!;
    return res.send({
      status: fresh.status,
      amount: fresh.amount / 100,
      numbers: fresh.numbers,
      ...(fresh.status === "awaiting" ? { paymentUrl: current(fresh).paymentUrl } : {}),
    });
  } catch (err) {
    return next(err instanceof ServerError ? err : ServerError.error500());
  }
};

/** "Pay again": a new attempt after a failed or expired one; a link still alive is given back as it is. */
export const retryPayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payment = await byLink(req);
    if (payment.status === "paid") return res.send({ status: "paid" });
    if (payment.status === "awaiting" && current(payment).expiresAt > new Date()) {
      return res.send({ status: "awaiting", paymentUrl: current(payment).paymentUrl });
    }
    if (!["failed", "expired", "awaiting"].includes(payment.status) || !paymentEnabled()) {
      return next(ServerError.error409("Оплату сейчас повторить нельзя"));
    }
    const orders = await Order.find({ _id: { $in: payment.orders } });
    const answer = await startAttempt(payment, orders);
    if (!("paymentUrl" in answer)) return next(ServerError.error503("Банк не ответил"));
    return res.send({ status: "awaiting", paymentUrl: answer.paymentUrl });
  } catch (err) {
    return next(err instanceof ServerError ? err : ServerError.error500());
  }
};

/**
 * Bank notice. Answered with "OK" once it is taken, or the bank repeats it for a month.
 * Only a signed notice of our terminal is taken; the paid effects run once, in the call that made the payment paid.
 */
export const tbankNotice = async (req: Request, res: Response) => {
  const notice = (req.body ?? {}) as Record<string, unknown>;
  if (!tbankConfigured() || notice.TerminalKey !== tbankTerminalKey() || !tbankTokenValid(notice)) {
    return res.status(400).send("invalid");
  }
  try {
    const paymentId = String(notice.PaymentId ?? "");
    const payment = await Payment.findOneAndUpdate(
      { "attempts.paymentId": paymentId },
      { $push: { notices: {
        at: new Date(), paymentId, status: String(notice.Status ?? ""), amount: Number(notice.Amount),
        success: notice.Success === true, errorCode: String(notice.ErrorCode ?? ""),
      } } },
      { new: true }
    );
    if (payment) await applyBankStatus(payment, paymentId, String(notice.Status ?? ""), Number(notice.Amount));
    else console.error("T-Bank notice for an unknown payment:", paymentId);
    return res.type("text/plain").send("OK");
  } catch (error) {
    console.error("T-Bank notice failed:", error);
    return res.status(500).send("error");
  }
};

const findOrder = (ref: string) =>
  /^ST-\d{4,}$/.test(ref)
    ? Order.findOne({ order_number: ref, anonymizedAt: null })
    : mongoose.isValidObjectId(ref)
      ? Order.findOne({ _id: ref, anonymizedAt: null })
      : Promise.resolve(null);

const current = (payment: IPayment) => payment.attempts[payment.attempts.length - 1];

const awaitingAnswer = (payment: TSavedPayment) => ({
  status: "awaiting",
  id: payment.id,
  key: payment.key,
  paymentUrl: current(payment).paymentUrl,
  amount: payment.amount / 100,
});

const byLink = async (req: Request): Promise<TSavedPayment> => {
  const key = String(req.query.k ?? "");
  const payment = mongoose.isValidObjectId(req.params.id) ? await Payment.findById(req.params.id) : null;
  const same = payment && key.length === payment.key.length && timingSafeEqual(Buffer.from(key), Buffer.from(payment.key));
  if (!payment || !same) throw ServerError.error404("Оплата не найдена");
  return payment;
};

/**
 * A new attempt at the bank. The previous one, if the bank may still take money on it, is cancelled first,
 * so the customer cannot pay twice through two live links.
 */
const startAttempt = async (payment: TSavedPayment, orders: TSavedOrder[]) => {
  const previous = payment.attempts.length ? current(payment) : undefined;
  if (payment.attempts.length >= MAX_ATTEMPTS) return { status: "unavailable", reason: "bank" };
  if (previous) await tbankCancel(previous.paymentId).catch(() => undefined);

  const first = payment.numbers[0] ?? String(orders[0]._id);
  const orderId = `${first}-${payment.attempts.length + 1}`;
  const link = `${FRONTEND_URL.replace(/\/$/, "")}/pay/${payment.id}?k=${payment.key}`;
  const expiresAt = new Date(Date.now() + LINK_HOURS * 3600_000);
  const contact = orders[0];
  let answer;
  try {
    answer = await tbankInit({
      Amount: payment.amount,
      OrderId: orderId,
      Description: `Заказ ${payment.numbers.join(", ") || first} в Пинхэд Студии`.slice(0, 140),
      NotificationURL: `${PUBLIC_API_URL}/api/payments/tbank/notify`,
      SuccessURL: link,
      FailURL: link,
      RedirectDueDate: tbankDate(expiresAt),
      Receipt: {
        ...(contact.owner_email ? { Email: contact.owner_email } : { Phone: `+${String(contact.owner_phone).replace(/\D/g, "")}` }),
        Taxation: TAXATION,
        Items: payment.items as never,
      },
    });
  } catch (error) {
    console.error("T-Bank Init failed:", (error as Error).message);
    return { status: "unavailable", reason: "bank" };
  }
  if (!answer.Success || !answer.PaymentId || !answer.PaymentURL) {
    console.error("T-Bank Init refused:", answer.ErrorCode, answer.Message, answer.Details);
    return { status: "unavailable", reason: "bank" };
  }

  payment.attempts.push({
    orderId, paymentId: String(answer.PaymentId), paymentUrl: answer.PaymentURL, createdAt: new Date(), expiresAt,
  });
  payment.status = "awaiting";
  await payment.save();
  await Order.updateMany({ _id: { $in: payment.orders } }, { $set: { payment_status: "awaiting", payment_id: payment._id } });
  return awaitingAnswer(payment);
};

/** A lost notice must not leave the customer waiting: a page still waiting after a while asks the bank. */
const checkWithBank = async (payment: TSavedPayment) => {
  const attempt = current(payment);
  const since = (attempt.checkedAt ?? attempt.createdAt).getTime();
  if (Date.now() - since < CHECK_AFTER_MS) return;
  await Payment.updateOne(
    { _id: payment._id, "attempts.paymentId": attempt.paymentId },
    { $set: { "attempts.$.checkedAt": new Date() } }
  );
  const state = await tbankGetState(attempt.paymentId).catch(() => null);
  if (state?.Success && state.Status) await applyBankStatus(payment, attempt.paymentId, state.Status, Number(state.Amount ?? payment.amount));
};

const FAILED: Record<string, TPaymentStatus> = {
  REJECTED: "failed",
  AUTH_FAIL: "failed",
  ATTEMPTS_EXPIRED: "failed",
  DEADLINE_EXPIRED: "expired",
  CANCELED: "canceled",
};

/** Moves the payment by a status the bank reported for one of its attempts. */
const applyBankStatus = async (payment: TSavedPayment, paymentId: string, status: string, amount: number) => {
  const isCurrent = current(payment)?.paymentId === paymentId;

  if (status === "CONFIRMED") {
    if (amount !== payment.amount) {
      console.error(`T-Bank confirmed ${amount} for payment ${payment.id} of ${payment.amount}: not marked paid`);
      return;
    }
    const paid = await Payment.findOneAndUpdate(
      { _id: payment._id, status: { $ne: "paid" } },
      { $set: { status: "paid", paidPaymentId: paymentId, paidAt: new Date() } },
      { new: true }
    );
    if (paid) return void announcePaid(paid).catch((error) => console.error("paid effects failed:", error));
    const doubled = await Payment.findOneAndUpdate(
      { _id: payment._id, paidPaymentId: { $ne: paymentId }, doubleCharge: { $ne: paymentId } },
      { $push: { doubleCharge: paymentId } },
      { new: true }
    );
    if (doubled) void announceDoubleCharge(doubled, paymentId).catch((error) => console.error("double charge note failed:", error));
    return;
  }

  if (status === "REFUNDED" || status === "PARTIAL_REFUNDED") {
    const next: TPaymentStatus = status === "REFUNDED" ? "refunded" : "partially_refunded";
    const refunded = await Payment.findOneAndUpdate(
      { _id: payment._id, paidPaymentId: paymentId, status: { $in: ["paid", "partially_refunded"] } },
      { $set: { status: next } },
      { new: true }
    );
    if (refunded) await Order.updateMany({ _id: { $in: refunded.orders } }, { $set: { payment_status: next } });
    return;
  }

  const next = FAILED[status];
  if (!next || !isCurrent) return;
  const moved = await Payment.findOneAndUpdate(
    { _id: payment._id, status: "awaiting", "attempts.paymentId": paymentId },
    { $set: { status: next } },
    { new: true }
  );
  if (moved && current(moved).paymentId === paymentId) {
    await Order.updateMany({ _id: { $in: moved.orders } }, { $set: { payment_status: next } });
  }
};

const rub = (kopecks: number) => `${Math.round(kopecks / 100).toLocaleString("ru-RU").replace(/\s/g, "\u00a0")}\u00a0₽`;

const announcePaid = async (payment: TSavedPayment) => {
  const paidAt = payment.paidAt ?? new Date();
  await Order.updateMany(
    { _id: { $in: payment.orders } },
    { $set: { isPayed: true, payment_status: "paid", paid_at: paidAt, paid_amount: payment.amount / 100 } }
  );
  const orders = await Order.find({ _id: { $in: payment.orders } }).lean();
  const when = paidAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const text = `Оплачено через СБП: ${rub(payment.amount)}, ${when} МСК, платёж Т-Банка № ${payment.paidPaymentId}`
    + (payment.numbers.length > 1 ? ` (одной оплатой заказы ${payment.numbers.join(", ")})` : "");
  const unmarked = await commentDeals(payment.numbers, text);

  const label = payment.numbers.join(", ") || String(payment._id);
  const email = orders.find((o) => o.owner_email)?.owner_email;
  if (email) {
    sendMail({
      to: email,
      subject: "Пинхэд Студия | Заказ оплачен",
      payload: `Заказ ${label} оплачен: ${rub(payment.amount)}. Менеджер свяжется с тобой, чек пришлёт банк.`,
    }).catch((error) => console.error("paid mail to client failed:", error));
  }
  sendMail({
    to: "studio@pnhd.ru",
    subject: `Заказ ${label} оплачен${unmarked.length ? ", отметьте в сделке" : ""}`,
    payload: `${text}.${unmarked.length ? ` Сделку в Битриксе не удалось отметить: ${unmarked.join(", ")}.` : ""}`,
  }).catch((error) => console.error("paid mail to staff failed:", error));
};

const announceDoubleCharge = async (payment: TSavedPayment, paymentId: string) => {
  const text = `Заказ оплачен второй раз: платёж Т-Банка № ${paymentId} на ${rub(payment.amount)}. Верните деньги клиенту в кабинете Т-Банка.`;
  await commentDeals(payment.numbers, text);
  sendMail({ to: "studio@pnhd.ru", subject: `Двойная оплата заказа ${payment.numbers.join(", ")}`, payload: text })
    .catch((error) => console.error("double charge mail failed:", error));
};

/** Orders the server could not price: the manager bills them by hand, the deal says why. */
const noteUnpriced = async (orders: TSavedOrder[]) => {
  // Once per order: a repeated request must not add the same comment again.
  const fresh = await Promise.all(orders.map((o) =>
    Order.updateOne({ _id: o._id, payment_status: { $ne: "manual" } }, { $set: { payment_status: "manual" } })));
  const numbers = orders
    .filter((_, i) => fresh[i].modifiedCount === 1)
    .map((o) => o.order_number)
    .filter((n): n is string => Boolean(n));
  await commentDeals(numbers, "Онлайн-оплата не предложена: сумма заказа требует проверки. Выставьте счёт вручную.").catch(() => undefined);
};

/** Adds a comment to the deal of each order number; returns the numbers whose deal was not found or not updated. */
const commentDeals = async (numbers: string[], comment: string): Promise<string[]> => {
  const failed: string[] = [];
  for (const number of numbers) {
    try {
      const list = await (await bitrixFetch(
        "crm.deal.list",
        new URLSearchParams({ [`filter[${DEAL_NUMBER_FIELD}]`]: number, "select[]": "ID" }).toString()
      )).json();
      const dealId = Array.isArray(list.result) ? (list.result[0] as { ID?: string } | undefined)?.ID : undefined;
      if (!dealId) {
        failed.push(number);
        continue;
      }
      await bitrixFetch(
        "crm.timeline.comment.add",
        new URLSearchParams({ "fields[ENTITY_ID]": dealId, "fields[ENTITY_TYPE]": "deal", "fields[COMMENT]": comment }).toString()
      );
    } catch (error) {
      const { name, code } = error as { name?: string; code?: string };
      console.error(`Bitrix24 failed, payment comment of ${number}:`, [name, code].filter(Boolean).join(" "));
      failed.push(number);
    }
  }
  return failed;
};
