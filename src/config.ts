import dotenv from "dotenv";

const ENV = dotenv.config();
const parsed = ENV.parsed ?? {};

const getEnv = (key: string, fallback?: string): string => {
  const value = parsed[key] ?? process.env[key];
  if (value === undefined || value === "") {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required env variable: ${key}`);
  }
  return value;
};

export const NODE_ENV = getEnv("NODE_ENV", "development");
export const IS_PRODUCTION = NODE_ENV === "production";

export const JWT_SECRET = getEnv(
  "JWT_SECRET",
  IS_PRODUCTION ? undefined : "dev-insecure-secret-change-me"
);
export const JWT_EXPIRES_IN = getEnv("JWT_EXPIRES_IN", "7d");

export const FRONTEND_URL = getEnv("FRONTEND_URL", "http://localhost:3000");

/**
 * Browser origins allowed to read API answers and send the session cookie:
 * the site itself plus CORS_ORIGINS (comma-separated, e.g. a local dev site).
 * Requests without an Origin header (server-side, curl) are not affected.
 */
export const CORS_ORIGINS = [FRONTEND_URL, ...getEnv("CORS_ORIGINS", "").split(",")]
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

/**
 * Public base URL of this API (no trailing slash), used in emails/templates
 * for absolute links to uploads. Examples:
 *   https://api.pnhd.ru
 *   https://api-stage.pnhd.ru
 *   http://localhost:8000
 */
export const PUBLIC_API_URL = getEnv(
  "PUBLIC_API_URL",
  IS_PRODUCTION ? "https://api.pnhd.ru" : "http://localhost:8000"
).replace(/\/$/, "");

/** Empty string in .env must not become Domain="" (browsers reject it). */
const rawCookieDomain = parsed.COOKIE_DOMAIN ?? process.env.COOKIE_DOMAIN;
export const COOKIE_DOMAIN =
  rawCookieDomain && rawCookieDomain.trim() !== ""
    ? rawCookieDomain.trim()
    : undefined;

/**
 * Cross-site cookies (SameSite=None; Secure) are required when the frontend
 * and API are on different sites (e.g. studio.pnhd.ru → pnhdstudioapi.ru).
 * When both use *.pnhd.ru and COOKIE_DOMAIN=.pnhd.ru, set COOKIE_CROSS_SITE=false.
 *
 * Override with COOKIE_CROSS_SITE=true|false. Otherwise: on in production, or
 * when FRONTEND_URL is not localhost.
 *
 * SameSite=None lets any website send requests with the visitor's session, so
 * keep it off whenever the frontend and API share a site.
 */
const explicitCrossSite = (
  parsed.COOKIE_CROSS_SITE ?? process.env.COOKIE_CROSS_SITE ?? ""
).toLowerCase();

const frontendIsLocal = (() => {
  try {
    const host = new URL(FRONTEND_URL).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return true;
  }
})();

export const USE_CROSS_SITE_COOKIES =
  explicitCrossSite === "true"
    ? true
    : explicitCrossSite === "false"
      ? false
      : IS_PRODUCTION || !frontendIsLocal;

export const AUTH_COOKIE_NAME = "token";

/** One uploaded file is at most 20 MB; a larger one is refused with 413 before it is read into memory in full. */
export const UPLOAD_OPTIONS = {
  limits: { fileSize: 20 * 1024 * 1024 },
  abortOnLimit: true,
};

export const OTP_TTL_MINUTES = parseInt(getEnv("OTP_TTL_MINUTES", "10"), 10);
export const OTP_MAX_ATTEMPTS = parseInt(getEnv("OTP_MAX_ATTEMPTS", "5"), 10);
export const OTP_RESEND_COOLDOWN_SECONDS = parseInt(
  getEnv("OTP_RESEND_COOLDOWN_SECONDS", "60"),
  10
);

/** Days an order keeps the customer's contacts; older orders are anonymized (name, phone, email, address, comment). */
const retentionDays = parseInt(getEnv("ORDER_RETENTION_DAYS", "365"), 10);
export const ORDER_RETENTION_DAYS = retentionDays > 0 ? retentionDays : 365;

/** The term applies to orders made from this day on; earlier orders are history and are never erased by the term. */
const retentionFrom = new Date(getEnv("ORDER_RETENTION_FROM", "2026-12-06T00:00:00+03:00"));
export const ORDER_RETENTION_FROM = Number.isNaN(retentionFrom.getTime())
  ? new Date("2026-12-06T00:00:00+03:00")
  : retentionFrom;

/**
 * Copies of orders for the internal system (src/controllers/orders-copy.ts). Off unless the address, the key and
 * the start date are all set; orders made before that date are not sent. In production the address must be https.
 */
const copyUrl = getEnv("ORDERS_COPY_URL", "");
const copyToken = getEnv("ORDERS_COPY_TOKEN", "");
const copyFrom = new Date(getEnv("ORDERS_COPY_FROM", ""));
const copyInterval = parseInt(getEnv("ORDERS_COPY_INTERVAL_SECONDS", "60"), 10);
const copyReady =
  copyUrl.startsWith(IS_PRODUCTION ? "https://" : "http") && copyToken.length >= 32 && !Number.isNaN(copyFrom.getTime());
if (copyUrl && !copyReady) {
  console.error("Orders copy is off: check ORDERS_COPY_URL, ORDERS_COPY_TOKEN and ORDERS_COPY_FROM");
}
export const ORDERS_COPY = copyReady
  ? { url: copyUrl, token: copyToken, from: copyFrom, intervalMs: (copyInterval > 0 ? copyInterval : 60) * 1000 }
  : null;
