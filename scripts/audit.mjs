// 6개 대표 카테고리 전수 점검. 배포 사이트의 /api/report(서버 캐시 12시간)를
// 순차 호출하므로 API 한도 소모를 최소화합니다. 사용: node scripts/audit.mjs [사이트주소]
const SITE = process.argv[2] || "https://ai-recommendation-anatomy.pages.dev";
const QUICK_WORDS = ["여행사 및 예약", "호텔", "치과", "노트북", "화장품", "배달"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path) {
  const res = await fetch(SITE + path);
  const data = await res.json();
  if (!res.ok) throw new Error(`${path} ${res.status} ${data.error || ""}`);
  return data;
}

const { categories } = await getJson("/api/categories");
const picks = [];
for (const w of QUICK_WORDS) {
  const hit = categories
    .filter((c) => c.name.includes(w.split(" ")[0]) && c.brands >= 20)
    .sort((a, b) => b.brands - a.brands)[0];
  if (hit && !picks.some((p) => p.key === hit.key)) picks.push(hit);
}

const report = { site: SITE, categories: [], totals: {} };
let tieCandidates = 0, sameTopCategories = 0, denomMismatch = 0;
const englishKeys = new Set(), brandSplits = [], purchaseMixed = [];

for (const [i, pick] of picks.entries()) {
  if (i > 0) await sleep(26000); // 분당 한도(10회) 회피: 리포트 1건=API 4회
  const r = await getJson(`/api/report?key=${encodeURIComponent(pick.key)}&v=2`);
  const overall = [...r.entities].sort((a, b) => a.rank - b.rank)[0];
  const consensusTop = r.entities.filter((e) => e.consensus != null)
    .slice().sort((a, b) => b.consensus - a.consensus || a.rank - b.rank)[0];
  const sameTop = Boolean(overall && consensusTop && overall.id === consensusTop.id);
  if (sameTop) sameTopCategories++;
  const ties = r.entities.filter((e) => (e.topSurfaces || []).length >= 2);
  tieCandidates += ties.length;
  for (const t of r.sourceTypeShare || []) {
    if (t.typeLabel === "기타" && t.type !== "other") englishKeys.add(t.type);
  }
  for (const d of r.topDomains || []) {
    if (d.typeLabel === "기타" && d.type !== "other") englishKeys.add(d.type);
  }
  const topType = (r.sourceTypeShare || [])[0] || null;
  const badgeConsistent = topType
    ? (topType.share >= 45) === (r.sourceBadge.type === "source-skew") : null;
  const topDomain = (r.topDomains || [])[0] || null;
  let mismatch = 0;
  for (const e of r.entities) {
    const shown = (e.sources || []).reduce((s, x) => s + x.answers, 0);
    if (e.sourcesTotal != null && shown + (e.sourcesOmitted?.answers || 0) !== e.sourcesTotal) mismatch++;
    const c = e.sourceConcentration;
    if (c && c.total !== e.sourcesTotal) mismatch++;
    if (c && Math.abs(Math.round((c.answers / c.total) * 1000) / 10 - c.share) > 0.1) mismatch++;
  }
  denomMismatch += mismatch;
  const names = r.entities.map((e) => e.name);
  for (const a of names) for (const b of names) {
    if (a !== b && b.startsWith(a) && b.length > a.length) brandSplits.push(`${r.category.name}: ${a} / ${b}`);
  }
  if (/쇼핑|구매|스토어|마켓/.test(r.category.name)) purchaseMixed.push(r.category.name);
  report.categories.push({
    key: pick.key, name: r.category.name, entities: r.entities.length,
    selfCitation: r.selfCitation || null,
    topDomain: topDomain ? { domain: topDomain.domain, answers: topDomain.answers,
      share: r.sourceTotalAnswers ? Math.round((topDomain.answers / r.sourceTotalAnswers) * 1000) / 10 : null } : null,
    topType, badge: r.sourceBadge, badgeConsistent,
    tieCandidates: ties.map((e) => e.name), sameTop, denomMismatch: mismatch,
  });
}
report.totals = {
  categories: picks.length, englishTypeKeys: [...englishKeys],
  tieCandidates, sameTopCategories, denomMismatch,
  brandSplits: [...new Set(brandSplits)], purchaseMixed,
};
console.log(JSON.stringify(report, null, 2));
