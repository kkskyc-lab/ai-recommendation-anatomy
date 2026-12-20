// GenRank.com 읽기 API 클라이언트 (서버 전용).
// 키는 Cloudflare 환경변수 GENRANK_API_KEY 에서만 읽습니다. 브라우저로 내려보내지 않습니다.

const BASE = "https://www.genrank.com/api/v2";

export class GenRankError extends Error {
  constructor(status, code, message) {
    super(message || `GenRank API ${status}`);
    this.status = status;
    this.code = code || "GENRANK_ERROR";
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
    const msg = res.status === 429
      ? "GenRank API 호출 한도에 닿았습니다. 잠시 후 다시 시도해 주세요."
      : (body && body.error) || `GenRank API 오류 (${res.status})`;
    throw new GenRankError(res.status === 401 || res.status === 403 ? 502 : res.status, code, msg);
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
    return json({ error: err.message, code: err.code }, err.status);
  }
  return json({ error: "알 수 없는 오류가 발생했습니다.", code: "INTERNAL" }, 500);
}
