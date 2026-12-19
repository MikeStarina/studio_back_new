import fetch from "node-fetch";
import { IS_PRODUCTION } from "../config";

/**
 * Bitrix24 is called only in production: a local or test API must not create contacts and deals in the live CRM.
 * BITRIX_ENABLED=1 turns it on elsewhere for a deliberate check.
 */
export const BITRIX_ENABLED = IS_PRODUCTION || process.env.BITRIX_ENABLED === "1";

/** Address of a local Bitrix stub for the API tests (tests/orders-bitrix.api.test.ts). Ignored in production. */
const STUB_URL = IS_PRODUCTION ? "" : process.env.BITRIX_STUB_URL ?? "";

/** Query of crm.contact.add. The customer's text is encoded: an "&" or "#" in the name must not cut off the phone. */
export const contactQuery = (name: string, phone: string): string =>
  new URLSearchParams({ "FIELDS[NAME]": name, "FIELDS[PHONE][0][VALUE]": phone }).toString();

/**
 * Inbound webhook addresses, e.g. https://pinhead.bitrix24.ru/rest/<user>/<key>. They carry the key:
 * only in the environment, never in the code or the logs.
 */
export const BITRIX_WEBHOOK_URL = (process.env.BITRIX_WEBHOOK_URL ?? "").replace(/\/+$/, "");
export const BITRIX_PAYMENT_WEBHOOK_URL = (process.env.BITRIX_PAYMENT_WEBHOOK_URL ?? "").replace(/\/+$/, "");

/** A hung Bitrix must not hold the customer's order: after this the call fails. */
const TIMEOUT_MS = 10_000;

/**
 * Bitrix24 REST call: `method` like crm.deal.add, `query` its parameters. They go in a POST body:
 * the text of an order does not fit into an address. When Bitrix is off nothing is sent and the answer is empty.
 */
export const bitrixFetch = async (
  method: string,
  query: string,
  webhook = BITRIX_WEBHOOK_URL
): Promise<{ json: () => Promise<{ result?: unknown }> }> => {
  if (!BITRIX_ENABLED && !STUB_URL) return { json: async () => ({}) };
  if (!webhook && !STUB_URL) throw new Error("Bitrix24 webhook address is not set");
  const base = STUB_URL ? `${STUB_URL}/rest` : webhook;
  return fetch(`${base}/${method}.json`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: query,
    timeout: TIMEOUT_MS,
  });
};
