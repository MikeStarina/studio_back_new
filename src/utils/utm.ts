const KEYS = ["source", "medium", "campaign", "content", "term"] as const;

/**
 * Ad tags of the visit as standard Bitrix24 deal fields: UTM_SOURCE and so on. The tags come from the browser:
 * anything but a non-empty string is skipped, a bad tag must not cost the order or the call request.
 */
export const utmDealFields = (utm: unknown): Record<string, string> => {
  const tags = (typeof utm === "object" && utm !== null ? utm : {}) as Record<string, unknown>;
  return Object.fromEntries(
    KEYS.flatMap((key) => {
      const value = tags[key];
      return typeof value === "string" && value.trim() ? [[`UTM_${key.toUpperCase()}`, value.trim().slice(0, 200)]] : [];
    }),
  );
};
