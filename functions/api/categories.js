// GET /api/categories?q=여행  — 카테고리 검색 (프록시, 키는 서버에만)
import { genrankGet, json, errorJson } from "../_lib/genrank.js";

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  try {
    const data = await genrankGet(env, "/categories", { q: q || undefined, limit: 1000 });
    // 화면에 필요한 필드만 추려서 내려보냅니다.
    const categories = (data.categories || [])
      .filter((c) => c.brands > 0)
      .map((c) => ({
        key: c.key,
        name: c.name_ko,
        level: c.level,
        parentKey: c.parent_key || null,
        brands: c.brands,
        questions: c.questions,
        leaders: (c.leaders || []).map((l) => l.name),
      }));
    return json({ total: categories.length, categories }, 200, 3600);
  } catch (err) {
    return errorJson(err);
  }
}
