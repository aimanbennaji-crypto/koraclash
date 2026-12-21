/**
 * Legends Clash v10 — Cloudflare Pages Function: /api/vote
 * Enforces strictly ONE vote per hashed IP per UTC day (YYYY-MM-DD) per poll_id
 * using Cloudflare D1 (env.DB) with ZERO raw IP storage for user privacy.
 *
 * Security hardening (v10):
 * - Fail-closed without env.VOTE_SALT when D1 is bound (no hardcoded fallback salt).
 * - Origin validation, 4 KB body cap, regex allowlists for pollId/choiceId.
 * - D1 rate_limits enforcement and X-Content-Type-Options: nosniff header.
 */
const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_PER_MIN = 20;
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

function isAllowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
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
  const windowKey = new Date().toISOString().slice(0, 16);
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
    const pollId = String(body.pollId || body.pollKey || "").trim().slice(0, 80);
    const choiceId = String(body.choiceId || "").trim().slice(0, 60);

    if (!/^[a-zA-Z0-9:_\-|]{3,80}$/.test(pollId) || !/^[a-zA-Z0-9_\-]{1,60}$/.test(choiceId)) {
      return jsonResp({ ok: false, error: "invalid_poll_or_choice" }, 400);
    }

    const voteDate = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)

    // If D1 is not bound yet, return a clean stub acknowledgement
    if (!env.DB) {
      return jsonResp({
        ok: true,
        stored: false,
        reason: "d1_not_configured",
        voteDate,
        pollId,
        choiceId,
      });
    }

    // Fail-closed: require dedicated salt secret when D1 is enabled
    const salt = String(env.VOTE_SALT || "").trim();
    if (!salt) {
      return jsonResp({ ok: false, error: "server_misconfigured_salt" }, 500);
    }

    const rawIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
      "anonymous";
    const rlHash = await sha256Hex(`${salt}:rl:${rawIp}`);
    const allowed = await checkRateLimit(env, "vote", rlHash);
    if (!allowed) {
      return jsonResp({ ok: false, error: "rate_limited" }, 429);
    }

    const ipHash = await sha256Hex(`${salt}:${voteDate}:${rawIp}`);

    // Atomic insert guarded by PRIMARY KEY (poll_id, vote_date, ip_hash)
    const insertRes = await env.DB.prepare(
      `INSERT OR IGNORE INTO daily_votes (poll_id, vote_date, ip_hash, choice_id)
       VALUES (?, ?, ?, ?)`
    )
      .bind(pollId, voteDate, ipHash, choiceId)
      .run();

    if (!insertRes?.meta?.changes) {
      return jsonResp(
        {
          ok: false,
          locked: true,
          error: "already_voted_today",
          voteDate,
          pollId,
        },
        429
      );
    }

    return jsonResp({
      ok: true,
      stored: true,
      voteDate,
      pollId,
      choiceId,
    });
  } catch (_) {
    return jsonResp({ ok: false, error: "vote_error" }, 500);
  }
}
