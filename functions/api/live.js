/**
 * Legends Clash v10 — Cloudflare Pages Function: /api/live
 * Dual-provider API-Football proxy (server-side only) with Cloudflare Edge Cache
 * TTL = 210 seconds (3.5 minutes) so concurrent visitors share ONE upstream call.
 *
 * Provider selection:
 * - If env.API_FOOTBALL_PROVIDER === "rapidapi" (and env.RAPIDAPI_KEY is set), uses RapidAPI.
 * - Else if env.API_FOOTBALL_KEY is set, uses direct api-sports.io.
 * - Else if env.RAPIDAPI_KEY is set, uses RapidAPI automatically.
 * - Else falls back cleanly to static /data/matches.json (zero fake LIVE matches).
 *
 * Security hardening (v10):
 * - Restricts `date` query parameter to ±1 day from UTC today (prevents quota churn).
 * - Adds AbortController 8s timeout on upstream fetch().
 */
const EDGE_CACHE_TTL_SECONDS = 210; // 3.5 min (within 180–240s target)
const UPSTREAM_TIMEOUT_MS = 8000;
const RAPIDAPI_HOST = "api-football-v1.p.rapidapi.com";

function mapStatus(shortCode) {
  const liveSet = new Set(["1H", "HT", "2H", "ET", "BT", "P", "LIVE", "INT"]);
  const doneSet = new Set(["FT", "AET", "PEN", "AWD", "WO"]);
  if (liveSet.has(shortCode)) return "live";
  if (doneSet.has(shortCode)) return "finished";
  return "upcoming";
}

function resolveAllowedDate(dateParam) {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam || "")) return todayStr;
  const candidate = new Date(`${dateParam}T00:00:00Z`);
  if (Number.isNaN(candidate.getTime())) return todayStr;
  const todayUtc = new Date(`${todayStr}T00:00:00Z`);
  const diffDays = Math.abs((candidate.getTime() - todayUtc.getTime()) / 86400000);
  return diffDays <= 1 ? dateParam : todayStr;
}

function resolveProviderConfig(env, dateStr) {
  const providerHint = String(env.API_FOOTBALL_PROVIDER || "").trim().toLowerCase();
  const directKey = String(env.API_FOOTBALL_KEY || "").trim();
  const rapidKey = String(env.RAPIDAPI_KEY || "").trim();
  const encodedDate = encodeURIComponent(dateStr);

  if (providerHint === "rapidapi" && rapidKey) {
    return {
      provider: "rapidapi",
      url: `https://${RAPIDAPI_HOST}/v3/fixtures?date=${encodedDate}`,
      headers: {
        "x-rapidapi-key": rapidKey,
        "x-rapidapi-host": RAPIDAPI_HOST,
        "Accept": "application/json"
      }
    };
  }
  if (directKey) {
    return {
      provider: "api-sports",
      url: `https://v3.football.api-sports.io/fixtures?date=${encodedDate}`,
      headers: {
        "x-apisports-key": directKey,
        "Accept": "application/json"
      }
    };
  }
  if (rapidKey) {
    return {
      provider: "rapidapi",
      url: `https://${RAPIDAPI_HOST}/v3/fixtures?date=${encodedDate}`,
      headers: {
        "x-rapidapi-key": rapidKey,
        "x-rapidapi-host": RAPIDAPI_HOST,
        "Accept": "application/json"
      }
    };
  }
  return null;
}

function normalizeFixtures(fixtures) {
  return (fixtures || []).slice(0, 40).map((f) => {
    const statusShort = f?.fixture?.status?.short || "NS";
    const elapsed = f?.fixture?.status?.elapsed;
    return {
      id: String(f?.fixture?.id || ""),
      leagueEn: f?.league?.name || "Football",
      leagueAr: f?.league?.name || "كرة قدم",
      homeEn: f?.teams?.home?.name || "Home",
      homeAr: f?.teams?.home?.name || "المستضيف",
      awayEn: f?.teams?.away?.name || "Away",
      awayAr: f?.teams?.away?.name || "الضيف",
      homeScore: f?.goals?.home ?? null,
      awayScore: f?.goals?.away ?? null,
      status: mapStatus(statusShort),
      statusLabel: statusShort === "NS" ? "Upcoming" : elapsed ? `${elapsed}'` : statusShort,
      kickoffIso: f?.fixture?.date || null
    };
  });
}

async function fallbackMatches(env, request, reason) {
  const url = new URL("/data/matches.json", request.url);
  try {
    const res = env.ASSETS
      ? await env.ASSETS.fetch(new Request(url.toString()))
      : await fetch(url.toString());
    if (res.ok) {
      const data = await res.json();
      return {
        source: "unconfigured",
        liveConfigured: false,
        reason,
        ttlSeconds: EDGE_CACHE_TTL_SECONDS,
        noteAr: data.noteAr,
        noteEn: data.noteEn,
        updatedAt: data.updatedAt || new Date().toISOString(),
        matches: [],
        demoMatches: data.demoMatches || []
      };
    }
  } catch (_) {
    // Return minimal empty safe response if static asset fetch fails
  }
  return {
    source: "fallback-empty",
    reason,
    ttlSeconds: EDGE_CACHE_TTL_SECONDS,
    updatedAt: new Date().toISOString(),
    matches: []
  };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const reqUrl = new URL(request.url);
  const today = resolveAllowedDate(reqUrl.searchParams.get("date"));

  // Normalized cache key restricted to bounded date
  const cacheKeyUrl = `${reqUrl.origin}/api/live?date=${today}`;
  const cacheKey = new Request(cacheKeyUrl, { method: "GET" });
  const cache = caches.default;

  // 1. Check Cloudflare Edge Cache first
  const cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    headers.set("X-KoraClash-Cache", "HIT");
    return new Response(cached.body, { status: cached.status, headers });
  }

  // 2. Graceful fallback if neither API_FOOTBALL_KEY nor RAPIDAPI_KEY is configured
  const providerCfg = resolveProviderConfig(env, today);
  if (!providerCfg) {
    const body = await fallbackMatches(env, request, "missing_api_key");
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${EDGE_CACHE_TTL_SECONDS}`,
        "X-KoraClash-Cache": "FALLBACK",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  // 3. Single upstream call with 8s timeout shared across visitors for 3.5 min
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(providerCfg.url, {
      headers: providerCfg.headers,
      signal: controller.signal
    });

    if (!upstream.ok) {
      throw new Error(`upstream_${upstream.status}`);
    }

    const json = await upstream.json();
    const matches = normalizeFixtures(json?.response || []);
    const payload = {
      source: "api-football-live",
      provider: providerCfg.provider,
      date: today,
      ttlSeconds: EDGE_CACHE_TTL_SECONDS,
      updatedAt: new Date().toISOString(),
      matches
    };

    const response = new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${EDGE_CACHE_TTL_SECONDS}, s-maxage=${EDGE_CACHE_TTL_SECONDS}`,
        "X-KoraClash-Cache": "MISS",
        "X-Content-Type-Options": "nosniff"
      }
    });

    context.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  } catch (err) {
    const reason = err?.name === "AbortError" ? "upstream_timeout" : "upstream_error";
    const body = await fallbackMatches(env, request, reason);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=60",
        "X-KoraClash-Cache": "ERROR-FALLBACK",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
