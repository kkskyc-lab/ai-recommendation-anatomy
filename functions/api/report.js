// GET /api/report?key=<category-key>
// rankings + matrix + graph + history 를 서버에서 합쳐 합의도·편향·급상승·출처 지표를 계산합니다.
// 리포트 1건이 API 4회 호출이라 서버 캐시(12시간)를 반드시 거칩니다.
import { genrankGet, errorJson, serveCached, GenRankError } from "../_lib/genrank.js";
import { buildReport } from "../_lib/analyze.js";

const REPORT_TTL_SECONDS = 12 * 3600;

export async function onRequestGet({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const key = (url.searchParams.get("key") || "").trim();
  if (!key || !/^[a-z0-9][a-z0-9-]*$/i.test(key)) {
    return errorJson(new GenRankError(400, "BAD_CATEGORY", "카테고리를 선택해 주세요."));
  }
  const enc = encodeURIComponent(key);
  try {
    return await serveCached(request, waitUntil, REPORT_TTL_SECONDS, async () => {
      const [rankings, matrix, graph, history] = await Promise.all([
        genrankGet(env, `/categories/${enc}/rankings`, { limit: 15 }),
        genrankGet(env, `/categories/${enc}/matrix`, { limit: 15 }),
        genrankGet(env, `/categories/${enc}/graph`, { nodes: 30, domains: 10 }),
        genrankGet(env, `/categories/${enc}/history`, { weeks: 12, top: 15 }),
      ]);
      return buildReport({ rankings, matrix, graph, history });
    });
  } catch (err) {
    return errorJson(err);
  }
}
