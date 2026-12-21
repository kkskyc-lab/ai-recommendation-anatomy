// GenRank.com 읽기 API 클라이언트 (서버 전용).
// 키는 Cloudflare 환경변수 GENRANK_API_KEY 에서만 읽습니다. 브라우저로 내려보내지 않습니다.

const BASE = "https://www.genrank.com/api/v2";

export class GenRankError extends Error {
  constructor(status, code, message, retryAfter = null) {
    super(message || `GenRank API ${status}`);
    this.status = status;
    this.code = code || "GENRANK_ERROR";
    this.retryAfter = retryAfter;
  }
}

export async function genrankGet(env, path, params = {}) {
  const key = env && env.GENRANK_API_KEY;
  if (!key) {
    throw new GenRankError(503, "KEY_NOT_CONFIGURED", "서버에 GenRank API 키가 설정되지 않았습니다.");
  }
  const url = new URL(BASE + path);
  url.searchParams.set("language", "ko");
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  let res;
  try {
    res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "manual",
    });
  } catch (e) {
    throw new GenRankError(502, "UPSTREAM_UNREACHABLE", "GenRank API에 연결하지 못했습니다.");
  }
  let body = null;
  try { body = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) {
    const code = (body && body.code) || (res.status === 429 ? "RATE_LIMITED" : "GENRANK_ERROR");
    const retryAfter = Number(res.headers.get("retry-after")) || null;
    const msg = res.status === 429
      ? "GenRank API 호출 한도에 닿았습니다. 잠시 후 다시 시도해 주세요."
      : (body && body.error) || `GenRank API 오류 (${res.status})`;
    throw new GenRankError(res.status === 401 || res.status === 403 ? 502 : res.status, code, msg, retryAfter);
  }
  return body;
}

export function json(data, status = 200, cacheSeconds = 0) {
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  if (cacheSeconds > 0) {
    headers["Cache-Control"] = `public, max-age=60, s-maxage=${cacheSeconds}, stale-while-revalidate=86400`;
  } else {
    headers["Cache-Control"] = "no-store";
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function errorJson(err) {
  if (err instanceof GenRankError) {
    const body = { error: err.message, code: err.code };
    if (err.retryAfter) body.retryAfter = err.retryAfter;
    return json(body, err.status);
  }
  return json({ error: "알 수 없는 오류가 발생했습니다.", code: "INTERNAL" }, 500);
}

// --- 서버 캐시 (Cloudflare Cache API) ---
// Pages Functions 응답은 Cache-Control 만으로 CDN에 캐시되지 않으므로
// caches.default 에 직접 넣고 꺼냅니다. 주간 데이터라 길게 잡고,
// 한도 초과·상류 오류 때는 만료된 캐시라도 내보내 화면이 비지 않게 합니다.
const STALE_KEEP_SECONDS = 7 * 24 * 3600;

function cacheStore() {
  return typeof caches !== "undefined" && caches.default ? caches.default : null;
}

export async function serveCached(request, waitUntil, ttlSeconds, producer) {
  const cache = cacheStore();
  const cacheKey = new Request(request.url, { method: "GET" });
  let cached = null;
  if (cache) {
    try { cached = await cache.match(cacheKey); } catch { cached = null; }
  }
  if (cached) {
    const cachedAt = Number(cached.headers.get("x-cached-at")) || 0;
    if (Date.now() - cachedAt < ttlSeconds * 1000) {
      const hit = new Response(cached.body, cached);
      hit.headers.set("x-cache", "HIT");
      return hit;
    }
  }
  try {
    const data = await producer();
    const res = json(data, 200, ttlSeconds);
    res.headers.set("x-cached-at", String(Date.now()));
    res.headers.set("x-cache", "MISS");
    if (cache) {
      const stored = res.clone();
      // 만료 후에도 stale 폴백용으로 일주일 보관합니다.
      stored.headers.set("Cache-Control", `public, max-age=${STALE_KEEP_SECONDS}`);
      const put = cache.put(cacheKey, stored).catch(() => {});
      if (waitUntil) waitUntil(put); else await put;
    }
    return res;
  } catch (err) {
    if (cached) {
      const stale = new Response(cached.body, cached);
      stale.headers.set("x-cache", "STALE");
      stale.headers.set("Cache-Control", "public, max-age=60");
      return stale;
    }
    throw err;
  }
}
