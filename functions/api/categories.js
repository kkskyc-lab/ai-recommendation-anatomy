// GET /api/categories — 카테고리 전체 목록 (프록시, 키는 서버에만)
// 검색은 브라우저에서 이 목록으로 처리하므로 q 파라미터는 받지 않습니다.
// 목록이 바뀌는 속도가 느려 서버 캐시 24시간을 거칩니다.
import { genrankGet, errorJson, serveCached } from "../_lib/genrank.js";

const CATEGORIES_TTL_SECONDS = 24 * 3600;

export async function onRequestGet({ request, env, waitUntil }) {
  try {
    return await serveCached(request, waitUntil, CATEGORIES_TTL_SECONDS, async () => {
      const data = await genrankGet(env, "/categories", { limit: 1000 });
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
      return { total: categories.length, categories };
    });
  } catch (err) {
    return errorJson(err);
  }
}
