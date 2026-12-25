const KEYS = ["source", "medium", "campaign", "content", "term"] as const;

/**
 * Ad tags of the visit as standard Bitrix24 deal fields: UTM_SOURCE and so on. The tags come from the browser:
 * anything but a non-empty string is skipped, a bad tag must not cost the order or the call request.
 */
export const utmDealFields = (utm: unknown): Record<string, string> => {
  const tags = (typeof utm === "object" && utm !== null ? utm : {}) as Record<string, unknown>;
  return Object.fromEntries(
    KEYS.flatMap((key) => {
      const tag = tags[key];
      // Half of an emoji left by the cut breaks encodeURIComponent, and with it the whole deal.
      const value = typeof tag === "string" ? tag.trim().slice(0, 200).replace(/\p{Surrogate}/gu, "") : "";
      return value ? [[`UTM_${key.toUpperCase()}`, value]] : [];
    }),
  );
};
