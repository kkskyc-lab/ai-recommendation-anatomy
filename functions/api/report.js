// GET /api/report?key=<category-key>
// rankings + matrix + graph + history 를 서버에서 합쳐 합의도·편향·급상승·출처 지표를 계산합니다.
import { genrankGet, json, errorJson, GenRankError } from "../_lib/genrank.js";
import { buildReport } from "../_lib/analyze.js";

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const key = (url.searchParams.get("key") || "").trim();
  if (!key || !/^[a-z0-9][a-z0-9-]*$/i.test(key)) {
    return errorJson(new GenRankError(400, "BAD_CATEGORY", "카테고리를 선택해 주세요."));
  }
  const enc = encodeURIComponent(key);
  try {
    const [rankings, matrix, graph, history] = await Promise.all([
      genrankGet(env, `/categories/${enc}/rankings`, { limit: 15 }),
      genrankGet(env, `/categories/${enc}/matrix`, { limit: 15 }),
      genrankGet(env, `/categories/${enc}/graph`, { nodes: 30, domains: 10 }),
      genrankGet(env, `/categories/${enc}/history`, { weeks: 12, top: 15 }),
    ]);
    const report = buildReport({ rankings, matrix, graph, history });
    // 주간 데이터: 1시간 캐시 + 하루 stale 허용으로 호출 한도를 아낍니다.
    return json(report, 200, 3600);
  } catch (err) {
    return errorJson(err);
  }
}
