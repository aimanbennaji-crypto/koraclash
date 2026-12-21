/**
 * KoraClash v2 — Cloudflare Pages Function: /api/geo
 * Returns visitor ISO-3166-1 alpha-2 country code from Cloudflare edge metadata
 * (zero cost, zero external calls, zero secrets).
 */
export async function onRequestGet({ request }) {
  const rawCountry =
    request.cf?.country ||
    request.headers.get("CF-IPCountry") ||
    "ALL";

  const country = /^[A-Z]{2}$/i.test(String(rawCountry).trim())
    ? String(rawCountry).trim().toUpperCase()
    : "ALL";

  const payload = {
    country,
    source: request.cf?.country
      ? "cf-request"
      : request.headers.get("CF-IPCountry")
        ? "cf-header"
        : "default",
    ts: new Date().toISOString()
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
