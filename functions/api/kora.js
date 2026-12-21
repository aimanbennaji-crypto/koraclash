/**
 * Legends Clash v10 — Cloudflare Pages Function: /api/kora
 * Hardened backend endpoint for non-monetary `kora` loyalty/contest points.
 * - GET: returns top seasonal leaderboard (nickname + points only, ZERO emails).
 * - POST: fail-closed when env.DB is bound:
 *     * Requires server-side auth token when env.REQUIRE_AUTH_FOR_KORA !== "false"
 *       (verify Google ID token / session JWT before crediting production D1 ledger).
 *     * Requires env.KORA_SALT secret (no hardcoded fallback salt).
 *     * Enforces Origin validation, 4 KB body cap, email/allowlist checks, and D1 rate limiting.
 */
const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_PER_MIN = 20;
const POINT_RULES = {
  weekly_trivia: 20,
  daily_guess: 10,
  matchup_vote: 5,
  weekly_poll: 5,
};
const ALLOWED_STATIC_ORIGINS = new Set([
  "https://koraclash.pages.dev",
  "https://legendsclash.app",
  "https://legendsclash.com",
  "https://www.legendsclash.com",
]);

async function sha256Hex(input) {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function cleanNick(raw) {
  return String(raw || "").replace(/[<>&"'`]/g, "").trim().slice(0, 24) || "Fan";
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return true; // Non-browser or same-origin callers omitting Origin
  try {
    const reqOrigin = new URL(request.url).origin;
    if (origin === reqOrigin) return true;
    if (ALLOWED_STATIC_ORIGINS.has(origin)) return true;
    if (env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) return true;
    const host = new URL(origin).hostname;
    if (host.endsWith(".koraclash.pages.dev")) return true;
  } catch (_) {
    return false;
  }
  return false;
}

async function readJsonCapped(request) {
  const cl = Number(request.headers.get("Content-Length") || "0");
  if (Number.isFinite(cl) && cl > MAX_BODY_BYTES) {
    return { error: "payload_too_large", status: 413 };
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return { error: "payload_too_large", status: 413 };
  }
  try {
    const parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "invalid_json", status: 400 };
    }
    return { data: parsed };
  } catch (_) {
    return { error: "invalid_json", status: 400 };
  }
}

async function checkRateLimit(env, prefix, ipHash) {
  const windowKey = new Date().toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM
  const bucketKey = `${prefix}:${ipHash}:${windowKey}`;
  const res = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket_key, hits, window_start)
     VALUES (?, 1, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET hits = hits + 1
     RETURNING hits`
  )
    .bind(bucketKey, windowKey)
    .first();
  return Number(res?.hits || 1) <= RATE_LIMIT_PER_MIN;
}

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function onRequestGet({ env }) {
  if (!env.DB) {
    return jsonResp({ ok: true, live: false, season: "2026-S1", rows: [] });
  }
  try {
    const { results } = await env.DB.prepare(
      `SELECT nickname, total_points FROM kora_leaderboard WHERE season_id = '2026-S1' LIMIT 20`
    ).all();
    return jsonResp({ ok: true, live: true, season: "2026-S1", rows: results || [] });
  } catch (_) {
    return jsonResp({ ok: false, error: "leaderboard_error" }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (!isAllowedOrigin(request, env)) {
      return jsonResp({ ok: false, error: "forbidden_origin" }, 403);
    }

    const parsed = await readJsonCapped(request);
    if (parsed.error) {
      return jsonResp({ ok: false, error: parsed.error }, parsed.status);
    }
    const body = parsed.data;
    const actionType = String(body.actionType || "").trim();
    const refKey = String(body.refKey || "").trim().slice(0, 80);
    const email = String(body.email || "").trim().toLowerCase();
    const nickname = cleanNick(body.nickname);
    const delta = POINT_RULES[actionType];

    if (!delta || !/^[a-z_]{4,32}$/.test(actionType) || !/^[a-zA-Z0-9:_\-|.]{3,80}$/.test(refKey)) {
      return jsonResp({ ok: false, error: "invalid_earn_payload" }, 400);
    }
    if (!isValidEmail(email)) {
      return jsonResp({ ok: false, error: "invalid_email" }, 400);
    }

    if (!env.DB) {
      return jsonResp({ ok: true, stored: false, reason: "d1_not_configured", pointsDelta: delta });
    }

    // Fail-closed: require dedicated salt secret when D1 is enabled
    const salt = String(env.KORA_SALT || "").trim();
    if (!salt) {
      return jsonResp({ ok: false, error: "server_misconfigured_salt" }, 500);
    }

    // Server-side Auth Gate: refuse unauthenticated D1 ledger writes in production.
    // To wire real Google Identity Services auth: verify the Bearer ID token signature
    // against Google's JWKS matching `env.GOOGLE_CLIENT_ID` and derive email from token.
    if (env.REQUIRE_AUTH_FOR_KORA !== "false") {
      const authHeader = request.headers.get("Authorization") || "";
      if (!authHeader.startsWith("Bearer ") || authHeader.length < 24) {
        return jsonResp({ ok: false, error: "auth_required" }, 401);
      }
      if (!env.GOOGLE_CLIENT_ID) {
        return jsonResp({ ok: false, error: "server_auth_not_configured" }, 501);
      }
      // Reject unverified tokens until JWKS signature verification is deployed
      return jsonResp({ ok: false, error: "token_verification_required" }, 401);
    }

    const rawIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
      "anonymous";
    const ipHash = await sha256Hex(`${salt}:rl:${rawIp}`);
    const allowed = await checkRateLimit(env, "kora", ipHash);
    if (!allowed) {
      return jsonResp({ ok: false, error: "rate_limited" }, 429);
    }

    const emailHash = await sha256Hex(`${salt}:${email}`);
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO kora_ledger (user_email_hash, nickname, action_type, points_delta, ref_key, season_id)
       VALUES (?, ?, ?, ?, ?, '2026-S1')`
    )
      .bind(emailHash, nickname, actionType, delta, refKey)
      .run();

    if (!res?.meta?.changes) {
      return jsonResp({ ok: false, duplicate: true, error: "already_awarded" }, 409);
    }
    return jsonResp({ ok: true, stored: true, pointsDelta: delta, season: "2026-S1" });
  } catch (_) {
    return jsonResp({ ok: false, error: "kora_ledger_error" }, 500);
  }
}
