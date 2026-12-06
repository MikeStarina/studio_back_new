import fetch from "node-fetch";
import { IS_PRODUCTION } from "../config";

/**
 * Bitrix24 is called only in production: a local or test API must not create contacts and deals in the live CRM.
 * BITRIX_ENABLED=1 turns it on elsewhere for a deliberate check.
 */
export const BITRIX_ENABLED = IS_PRODUCTION || process.env.BITRIX_ENABLED === "1";

/** `fetch` for Bitrix24 REST calls. When Bitrix is off nothing is sent and the answer is an empty result. */
export const bitrixFetch = async (url: string): Promise<{ json: () => Promise<{ result?: unknown }> }> =>
  BITRIX_ENABLED ? fetch(url) : { json: async () => ({}) };
