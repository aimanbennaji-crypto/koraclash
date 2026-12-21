/**
 * Legends Clash v10 — Cloudflare Pages Function: /api/trivia
 * Hardened Weekly Trivia Challenge endpoint:
 * - Required valid email (stored as SHA-256 hash only; NEVER exposed publicly)
 * - Optional public nickname (sanitized plain text, shown on Winner spotlight)
 * - One entry per (challenge_id, email_hash) enforced by D1 UNIQUE constraint
 * - Fail-closed without env.TRIVIA_SALT when D1 is bound
 * - Origin check, 4 KB body cap, answerIndex bounds (0..3), and D1 rate limiting
 */
const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_PER_MIN = 15;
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

function cleanNickname(raw) {
  return String(raw || "")
    .replace(/[<>&"'`]/g, "")
    .trim()
    .slice(0, 32);
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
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
    const challengeId = String(body.challengeId || "").trim().slice(0, 64);
    const email = String(body.email || "").trim().toLowerCase();
    const nickname = cleanNickname(body.nickname);
    const answerIndex = Number.isInteger(body.answerIndex) ? body.answerIndex : -1;

    if (!/^[a-zA-Z0-9_\-]{3,64}$/.test(challengeId) || answerIndex < 0 || answerIndex > 3) {
      return jsonResp({ ok: false, error: "invalid_challenge_or_answer" }, 400);
    }
    if (!isValidEmail(email)) {
      return jsonResp({ ok: false, error: "invalid_email" }, 400);
    }

    if (!env.DB) {
      return jsonResp({
        ok: true,
        stored: false,
        reason: "d1_not_configured",
        challengeId,
        nickname,
      });
    }

    // Fail-closed: require dedicated salt secret when D1 is enabled
    const salt = String(env.TRIVIA_SALT || "").trim();
    if (!salt) {
      return jsonResp({ ok: false, error: "server_misconfigured_salt" }, 500);
    }

    const rawIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
      "anonymous";
    const ipHash = await sha256Hex(`${salt}:rl:${rawIp}`);
    const allowed = await checkRateLimit(env, "trivia", ipHash);
    if (!allowed) {
      return jsonResp({ ok: false, error: "rate_limited" }, 429);
    }

    const emailHash = await sha256Hex(`${salt}:${email}`);
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO trivia_entries (challenge_id, email_hash, nickname, answer_index)
       VALUES (?, ?, ?, ?)`
    )
      .bind(challengeId, emailHash, nickname || "Anonymous", answerIndex)
      .run();

    if (!res?.meta?.changes) {
      return jsonResp(
        { ok: false, duplicate: true, error: "already_submitted_this_week" },
        409
      );
    }

    return jsonResp({
      ok: true,
      stored: true,
      challengeId,
      nickname: nickname || "Anonymous",
    });
  } catch (_) {
    return jsonResp({ ok: false, error: "trivia_error" }, 500);
  }
}
