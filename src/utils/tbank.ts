import { createHash, timingSafeEqual } from "crypto";
import fetch from "node-fetch";

/**
 * T-Bank internet acquiring, API v2 (https://developer.tbank.ru/eacq/api).
 * Keys come from the environment only. TBANK_API_URL points the calls to a stub in the API tests
 * or to the bank test environment; by default it is the live address, which also serves DEMO terminals.
 */
const API_URL = (process.env.TBANK_API_URL || "https://securepay.tinkoff.ru/v2").replace(/\/+$/, "");
const TERMINAL_KEY = process.env.TBANK_TERMINAL_KEY ?? "";
const PASSWORD = process.env.TBANK_PASSWORD ?? "";

/** The bank answers a notice within 10 s; our own calls get the same limit so a hung bank never holds a customer. */
const TIMEOUT_MS = 10_000;

export const tbankConfigured = () => Boolean(TERMINAL_KEY && PASSWORD);
export const tbankTerminalKey = () => TERMINAL_KEY;

type Scalar = string | number | boolean;

/**
 * Request and notice signature: root-level scalar values plus Password, sorted by key, joined, SHA-256 hex.
 * Nested objects and arrays (Receipt, DATA, Data) and Token itself are not signed; booleans are signed as "true"/"false".
 */
export const tbankToken = (params: Record<string, unknown>, password = PASSWORD): string => {
  const pairs = (Object.entries({ ...params, Password: password }) as Array<[string, unknown]>)
    .filter((entry): entry is [string, Scalar] =>
      entry[0] !== "Token" && ["string", "number", "boolean"].includes(typeof entry[1]));
  const joined = pairs
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => String(value))
    .join("");
  return createHash("sha256").update(joined, "utf8").digest("hex");
};

export const tbankTokenValid = (params: Record<string, unknown>): boolean => {
  const given = typeof params.Token === "string" ? params.Token : "";
  const expected = tbankToken(params);
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
};

export interface TbankAnswer {
  Success?: boolean;
  ErrorCode?: string;
  Message?: string;
  Details?: string;
  Status?: string;
  PaymentId?: string | number;
  PaymentURL?: string;
  Amount?: number;
  OrderId?: string;
}

const call = async (method: string, body: Record<string, unknown>): Promise<TbankAnswer> => {
  const signed = { TerminalKey: TERMINAL_KEY, ...body };
  const res = await fetch(`${API_URL}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...signed, Token: tbankToken(signed) }),
    timeout: TIMEOUT_MS,
  });
  if (!res.ok) throw new Error(`T-Bank ${method}: HTTP ${res.status}`);
  return (await res.json()) as TbankAnswer;
};

export interface ReceiptItem {
  Name: string;
  Price: number;
  Quantity: number;
  Amount: number;
  Tax: string;
  PaymentMethod: "full_prepayment";
  PaymentObject: "commodity" | "service";
  MeasurementUnit?: string;
}

export interface InitRequest {
  Amount: number;
  OrderId: string;
  Description: string;
  NotificationURL: string;
  SuccessURL: string;
  FailURL: string;
  RedirectDueDate: string;
  Receipt: { Email?: string; Phone?: string; Taxation: string; Items: ReceiptItem[] };
}

/** Creates the payment; the answer has PaymentId and PaymentURL, the bank form where the customer pays. */
export const tbankInit = (request: InitRequest) => call("Init", { PayType: "O", ...request });

export const tbankGetState = (paymentId: string) => call("GetState", { PaymentId: paymentId });

/** Cancels a payment that was not paid; after payment the same call is a refund. */
export const tbankCancel = (paymentId: string) => call("Cancel", { PaymentId: paymentId });

/** RedirectDueDate in the bank format, Moscow time: YYYY-MM-DDTHH:MM:SS+03:00. */
export const tbankDate = (date: Date): string =>
  new Date(date.getTime() + 3 * 3600_000).toISOString().slice(0, 19) + "+03:00";
