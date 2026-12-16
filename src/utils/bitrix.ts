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

/** A hung Bitrix must not hold the customer's order: after this the call fails. */
const TIMEOUT_MS = 10_000;

/**
 * Bitrix24 REST call. The query of `url` goes in a POST body: the text of an order does not fit into an address.
 * When Bitrix is off nothing is sent and the answer is an empty result.
 */
export const bitrixFetch = async (url: string): Promise<{ json: () => Promise<{ result?: unknown }> }> => {
  if (!BITRIX_ENABLED && !STUB_URL) return { json: async () => ({}) };
  const { origin, pathname, search } = new URL(url);
  return fetch(`${STUB_URL || origin}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: search.slice(1),
    timeout: TIMEOUT_MS,
  });
};
