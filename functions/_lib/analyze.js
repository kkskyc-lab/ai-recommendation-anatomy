// 핵심 분석 로직. 모든 지표는 GenRank API 응답(rankings/matrix/graph/history)에서 계산합니다.
// 순위 변화 + AI 서비스별 차이 + 출처, 세 축을 결합합니다.

const round1 = (n) => Math.round(n * 10) / 10;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// 출처 도메인 분류 라벨: API가 어떤 영문 키를 주든 화면에는 한글만 나갑니다.
// 매핑에 없는 키는 "기타"로 떨어뜨려 영문 라벨이 새지 않게 합니다.
export const SOURCE_TYPE_LABELS = {
  portal: "포털", social: "소셜·영상", directory: "디렉터리·공식", other: "기타",
  shopping: "쇼핑", ecommerce: "쇼핑", "e-commerce": "쇼핑", marketplace: "쇼핑·마켓플레이스",
  commerce: "쇼핑", price: "가격비교", comparison: "비교·리뷰", review: "리뷰",
  news: "뉴스·언론", media: "뉴스·언론", blog: "블로그", community: "커뮤니티",
  forum: "커뮤니티", cafe: "커뮤니티", video: "영상", youtube: "영상",
  official: "공식", brand: "브랜드 공식", government: "공공기관", public: "공공기관",
  education: "교육", finance: "금융", bank: "금융", insurance: "보험",
  travel: "여행", hotel: "숙박", food: "음식점", restaurant: "음식점",
  health: "의료·건강", medical: "의료·건강", hospital: "의료·건강",
  realestate: "부동산", "real-estate": "부동산", job: "채용", jobs: "채용",
  entertainment: "엔터테인먼트", sports: "스포츠", tech: "기술·IT",
  wiki: "백과·참고", reference: "백과·참고", search: "검색",
  map: "지도·지역", local: "지역 정보", booking: "예약", delivery: "배달",
  beauty: "뷰티", fashion: "패션", auto: "자동차", game: "게임",
  app: "앱·플랫폼", platform: "플랫폼", service: "서비스", ai: "AI 서비스",
};
export function sourceTypeLabel(type) {
  return SOURCE_TYPE_LABELS[String(type || "").toLowerCase()] || "기타";
}
// 집중도 배지 임계값 (툴팁·기준 설명과 코드가 같은 값을 쓰도록 상수로 고정)
export const SOURCE_SKEW_THRESHOLD = 45;        // 카테고리: 1위 출처 유형 점유율 %
export const SOURCE_CONCENTRATED_BRAND = 40;   // 후보: 자사 도메인 점유율 %
export const SOURCE_CONCENTRATED_SINGLE = 55;  // 후보: 단일 도메인 점유율 %
export const isSelfCitation = (domain) =>
  ["genrank.com", "www.genrank.com"].includes(normalizeDomain(domain));

// 매트릭스 한 행(엔터티) → 합의도 점수와 편향 배지
export function analyzeMatrixRow(row, surfaces) {
  const cells = (row.cells || []).map((cell, i) => {
    const surface = surfaces[i] || {};
    const rate = cell.trials > 0 ? cell.mentions / cell.trials : 0;
    return {
      modelId: cell.model_id,
      surfaceName: surface.name || cell.model_id,
      weight: surface.weight || 1,
      trials: cell.trials,
      mentions: cell.mentions,
      rate: round1(rate * 100), // %
    };
  });
  const scored = cells.filter((c) => c.trials > 0);
  if (scored.length === 0) {
    return { consensus: 0, meanRate: 0, spread: 0, badges: [], cells, topSurfaces: [] };
  }
  const weightSum = scored.reduce((s, c) => s + c.weight, 0);
  const weightedMean = scored.reduce((s, c) => s + (c.rate / 100) * c.weight, 0) / weightSum;
  const rates = scored.map((c) => c.rate / 100);
  const spread = Math.max(...rates) - Math.min(...rates);
  // 고르게(편차 작게) 많이 언급될수록 높음. 편차 0.5 이상이면 최대 40% 할인.
  const consensus = clamp(Math.round(weightedMean * 100 * (1 - Math.min(spread, 0.5) * 0.8)), 0, 100);

  const badges = [];
  const mean = rates.reduce((s, r) => s + r, 0) / rates.length;
  if (mean > 0) {
    // 미언급 모델은 한 배지로 묶습니다. 1곳이면 모델명을, 2곳 이상이면 개수만 표기하고
    // 구체적 모델명은 펼친 카드의 요약 박스(anatomySummary)에서 확인하게 합니다.
    const zeroSurfaces = scored.filter((c) => c.mentions === 0).map((c) => c.surfaceName);
    if (zeroSurfaces.length === 1) {
      badges.push({ type: "zero-on", label: `${zeroSurfaces[0]} 미언급(0%)`,
        surface: zeroSurfaces[0], surfaces: zeroSurfaces, count: 1 });
    } else if (zeroSurfaces.length >= 2) {
      badges.push({ type: "zero-on", label: `AI ${zeroSurfaces.length}곳 미언급(0%)`,
        surfaces: zeroSurfaces, count: zeroSurfaces.length });
    }
    for (const c of scored) {
      const r = c.rate / 100;
      if (c.mentions === 0) {
        continue;
      } else if (r >= mean * 1.6 && r - mean >= 0.12) {
        badges.push({ type: "strong-on", label: `${c.surfaceName}에서 강함`, surface: c.surfaceName });
      } else if (r <= mean * 0.45 && mean - r >= 0.12) {
        badges.push({ type: "weak-on", label: `${c.surfaceName}에서 약함`, surface: c.surfaceName });
      }
    }
    const minRate = Math.min(...rates), maxRate = Math.max(...rates);
    const extremeRatio = minRate > 0 && maxRate / minRate >= 4 && spread >= 0.2;
    if (spread >= 0.35 || extremeRatio) {
      badges.push({ type: "spread-warn", label: "편차 주의" });
    }
  }
  if (badges.length === 0 && spread <= 0.15 && weightedMean >= 0.25) {
    badges.push({ type: "even", label: "AI들 고르게 추천" });
  }
  // 최고 언급률 모델: 동점이면 전부 묶어 표기할 수 있게 목록으로 반환
  const maxRate = Math.max(...scored.map((c) => c.rate));
  const topSurfaces = maxRate > 0
    ? scored.filter((c) => c.rate === maxRate).map((c) => ({ name: c.surfaceName, rate: c.rate }))
    : [];
  return { consensus, meanRate: round1(weightedMean * 100), spread: round1(spread * 100), badges, cells, topSurfaces };
}

// 순위 변화 → 급상승 신호
export function momentum(rank, previousRank, historyPoints) {
  const delta = previousRank != null && rank != null ? previousRank - rank : null;
  // 최근 구간 기울기: 같은 방법론 메이저 안에서만 계산 (경계 넘으면 끊음)
  let slope = null;
  if (Array.isArray(historyPoints) && historyPoints.length >= 2) {
    const pts = historyPoints.filter((p) => p.rank != null);
    if (pts.length >= 2) {
      const first = pts[0], last = pts[pts.length - 1];
      slope = round1((first.rank - last.rank) / Math.max(1, pts.length - 1)); // 주당 순위 상승폭
    }
  }
  let signal = "steady", label = "순위 유지";
  if (delta != null && delta >= 3) { signal = "rising"; label = `급상승 ▲${delta}`; }
  else if (delta != null && delta >= 1) { signal = "up"; label = `상승 ▲${delta}`; }
  else if (delta != null && delta <= -3) { signal = "falling"; label = `하락 ▼${-delta}`; }
  else if (delta != null && delta <= -1) { signal = "down"; label = `하락 ▼${-delta}`; }
  else if (delta == null) { signal = "new"; label = "신규 진입"; }
  return { delta, slopePerWeek: slope, signal, label };
}

// 히스토리 points를 엔터티별로 묶고, 방법론 메이저 경계에서 구간을 나눔
export function historyByEntity(history) {
  const weeks = history.weeks || [];
  const versionByWeek = new Map(weeks.map((w) => [w.week_start, w.methodology_version]));
  const major = (v) => (v ? String(v).split(".")[0] : null);
  const byEntity = new Map();
  for (const p of history.points || []) {
    if (!byEntity.has(p.entity_id)) byEntity.set(p.entity_id, []);
    byEntity.get(p.entity_id).push({
      week: p.week_start, rank: p.rank, score: p.score,
      version: versionByWeek.get(p.week_start) || null,
    });
  }
  for (const pts of byEntity.values()) {
    pts.sort((a, b) => a.week.localeCompare(b.week));
    // 메이저 버전이 바뀌는 지점에 break 표시 (추이를 끊어 그림)
    for (let i = 1; i < pts.length; i++) {
      const a = major(pts[i - 1].version), b = major(pts[i].version);
      pts[i].breakBefore = Boolean(a && b && a !== b);
    }
  }
  return byEntity;
}

// m.blog.naver.com 같은 모바일 서브도메인을 기본 도메인으로 정규화
export function normalizeDomain(domain) {
  return String(domain || "").trim().toLowerCase().replace(/^m\./, "");
}

// 출처 그래프 → 엔터티별 출처 도메인과 카테고리 전체 출처 편중도
export function sourceProfile(graph) {
  const rawDomains = (graph.sources && graph.sources.domains) || [];
  const links = (graph.sources && graph.sources.links) || [];
  // m. 서브도메인을 기본 도메인으로 합산 (유형은 답변 수가 많은 쪽을 대표로)
  const domainMap = new Map();
  for (const d of rawDomains) {
    const domain = normalizeDomain(d.domain);
    if (!domain) continue;
    const prev = domainMap.get(domain);
    if (!prev) domainMap.set(domain, { domain, type: d.type, answers: d.answers || 0 });
    else {
      if ((d.answers || 0) > prev.answers) prev.type = d.type;
      prev.answers += d.answers || 0;
    }
  }
  const domains = [...domainMap.values()].sort((a, b) => b.answers - a.answers);
  const typeByDomain = new Map(domains.map((d) => [d.domain, d.type]));
  const byEntity = new Map();
  for (const link of links) {
    const domain = normalizeDomain(link.domain);
    if (!domain) continue;
    if (!byEntity.has(link.entity_id)) byEntity.set(link.entity_id, new Map());
    const perDomain = byEntity.get(link.entity_id);
    const prev = perDomain.get(domain);
    if (prev) prev.answers += link.answers || 0;
    else perDomain.set(domain, {
      domain, type: typeByDomain.get(domain) || "other",
      typeLabel: sourceTypeLabel(typeByDomain.get(domain) || "other"),
      selfCitation: isSelfCitation(domain), answers: link.answers || 0,
    });
  }
  for (const [id, perDomain] of byEntity) {
    byEntity.set(id, [...perDomain.values()].sort((a, b) => b.answers - a.answers));
  }

  const totalAnswers = domains.reduce((s, d) => s + d.answers, 0);
  const byType = {};
  for (const d of domains) byType[d.type] = (byType[d.type] || 0) + d.answers;
  const typeShare = Object.entries(byType)
    .map(([type, answers]) => ({
      type, typeLabel: sourceTypeLabel(type), answers,
      share: totalAnswers ? round1((answers / totalAnswers) * 100) : 0,
    }))
    .sort((a, b) => b.answers - a.answers);
  const top = typeShare[0];
  const badge = top && top.share >= SOURCE_SKEW_THRESHOLD
    ? { type: "source-skew",
        label: `출처 ${sourceTypeLabel(top.type)} 중심 ${top.share}% (${top.answers}/${totalAnswers}건)`,
        title: `기준: 1위 출처 유형 점유율 ${SOURCE_SKEW_THRESHOLD}% 이상이면 집중으로 표시` }
    : { type: "source-even", label: "출처 고르게 분산",
        title: `기준: 1위 출처 유형 점유율 ${SOURCE_SKEW_THRESHOLD}% 미만이면 분산으로 표시` };
  const shown = domains.slice(0, 10).map((d) => ({
    ...d, typeLabel: sourceTypeLabel(d.type), selfCitation: isSelfCitation(d.domain),
  }));
  const omitted = domains.slice(10);
  const self = domains.find((d) => isSelfCitation(d.domain));
  return {
    byEntity, topDomains: shown, typeShare, badge, totalAnswers,
    omittedDomains: { domains: omitted.length, answers: omitted.reduce((s, d) => s + d.answers, 0) },
    selfCitation: self ? { domain: self.domain, answers: self.answers,
      share: totalAnswers ? round1((self.answers / totalAnswers) * 100) : 0 } : null,
  };
}

const compactLatin = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// 도메인이 브랜드 자사 도메인으로 보이는지 (slug·영문명과 도메인 라벨 비교)
export function isBrandDomain(name, slug, domain) {
  const parts = String(domain || "").toLowerCase().split(".").filter(Boolean);
  const krSecondLevel = parts.length >= 3 && parts[parts.length - 1] === "kr"
    && ["co", "or", "ne", "go", "ac", "re", "pe", "hs", "ms", "es", "sc"].includes(parts[parts.length - 2]);
  const label = compactLatin(krSecondLevel ? parts[parts.length - 3] : parts[parts.length - 2] || "");
  if (label.length < 4) return false;
  const candidates = [compactLatin(slug), compactLatin(name)].filter((s) => s.length >= 4);
  return candidates.some((c) => c.includes(label) || label.includes(c));
}

// 신호들을 조합한 1줄 해부 요약
export function anatomySummary(e) {
  const parts = [];
  const zeroNames = (e.badges || []).filter((b) => b.type === "zero-on")
    .flatMap((b) => b.surfaces || (b.surface ? [b.surface] : []));
  const strong = (e.badges || []).find((b) => b.type === "strong-on");
  const weak = (e.badges || []).find((b) => b.type === "weak-on");
  if (zeroNames.length) parts.push(`${zeroNames.join("·")}에서는 아직 언급이 없습니다`);
  if ((e.badges || []).some((b) => b.type === "spread-warn")) {
    parts.push(`AI별 언급률 편차가 ${e.spread}%p로 크게 갈립니다`);
  } else if (strong && weak) {
    parts.push(`${strong.surface}에서는 강하고 ${weak.surface}에서는 약합니다`);
  } else if (strong) {
    parts.push(`${strong.surface}에서 특히 강하게 추천됩니다`);
  } else if (weak) {
    parts.push(`${weak.surface}에서는 상대적으로 약합니다`);
  }
  if (e.topSurfaces && e.topSurfaces.length >= 2) {
    parts.push(`최고 언급률은 ${e.topSurfaces.map((t) => t.name).join("·")}가 ${e.topSurfaces[0].rate}%로 동점입니다`);
  }
  if (e.sourceConcentration && e.sourceConcentration.share >= 40) {
    const c = e.sourceConcentration;
    parts.push(`근거 출처가 ${c.domain}에 ${c.answers}/${c.total}건, ${c.share}% 몰려 있습니다`);
  }
  if (e.risingTrend) {
    parts.push(e.momentum && e.momentum.delta >= 2
      ? `전주보다 ${e.momentum.delta}계단 오른 상승세입니다`
      : "최근 순위 추이가 가파르게 오르고 있습니다");
  }
  if ((e.badges || []).some((b) => b.type === "consensus-inversion")) {
    parts.push(`종합 ${e.rank}위보다 합의도는 ${e.consensusRank}위로 더 높습니다`);
  }
  if (!parts.length) {
    if ((e.badges || []).some((b) => b.type === "even")) {
      parts.push("여러 AI가 고르게 추천해 합의도가 안정적입니다");
    } else if (e.consensus != null) {
      parts.push(`합의도 ${e.consensus}점으로 AI 간 추천 강도를 교차 확인해 보세요`);
    } else {
      parts.push("아직 해부할 측정 데이터가 충분하지 않습니다");
    }
  }
  return parts.slice(0, 3).join(" · ") + ".";
}

// 집계 기간(주 단위) 계산: 시작 주와 끝 주를 모두 포함합니다.
export function windowWeeks(window) {
  if (!window?.from_week || !window?.to_week) return null;
  const from = Date.parse(window.from_week), to = Date.parse(window.to_week);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return Math.round((to - from) / (7 * 24 * 3600 * 1000)) + 1;
}
function withWeeks(window) {
  return window ? { ...window, weeks: windowWeeks(window) } : null;
}

// rankings + matrix + graph + history → 화면용 리포트
export function buildReport({ rankings, matrix, graph, history }) {
  const surfaces = matrix.surfaces || [];
  const matrixById = new Map((matrix.rows || []).map((r) => [r.id, r]));
  const hist = historyByEntity(history);
  const sources = sourceProfile(graph);

  const entities = (rankings.rankings || []).map((r) => {
    const row = matrixById.get(r.id);
    const m = row ? analyzeMatrixRow(row, surfaces)
      : { consensus: null, meanRate: null, spread: null, badges: [], cells: [], topSurfaces: [] };
    const points = hist.get(r.id) || [];
    // 기울기는 마지막 방법론 구간 안에서만
    const lastBreak = points.map((p, i) => (p.breakBefore ? i : -1)).reduce((a, b) => Math.max(a, b), 0);
    const recentPoints = points.slice(lastBreak);
    const entitySources = sources.byEntity.get(r.id) || [];
    const sourceTotal = entitySources.reduce((s, x) => s + x.answers, 0);
    const topSource = entitySources[0] || null;
    const sourceConcentration = topSource && sourceTotal > 0 ? {
      domain: topSource.domain, answers: topSource.answers, total: sourceTotal,
      share: round1((topSource.answers / sourceTotal) * 100),
      brandDomain: isBrandDomain(r.name, r.slug, topSource.domain),
      selfCitation: isSelfCitation(topSource.domain),
    } : null;
    const omittedSources = entitySources.slice(6);
    const badges = [...m.badges];
    if (sourceConcentration && sourceConcentration.share >= SOURCE_CONCENTRATED_BRAND && sourceConcentration.brandDomain) {
      badges.push({ type: "source-concentrated", label: "자사·단일 출처 집중",
        title: `기준: 자사 도메인이 후보 출처의 ${SOURCE_CONCENTRATED_BRAND}% 이상` });
    } else if (sourceConcentration && sourceConcentration.share >= SOURCE_CONCENTRATED_SINGLE) {
      badges.push({ type: "source-concentrated", label: "단일 출처 집중",
        title: `기준: 단일 도메인이 후보 출처의 ${SOURCE_CONCENTRATED_SINGLE}% 이상` });
    }
    const mom = momentum(r.rank, r.previous_rank ?? null, recentPoints);
    const recentGain = recentPoints.length >= 2
      ? recentPoints[0].rank - recentPoints[recentPoints.length - 1].rank : 0;
    // 카드 상단에 상승 ▲N/급상승 ▲N이 이미 표시되므로 하단 "상승세" 배지는 만들지 않고,
    // 요약 문장용 신호로만 남깁니다.
    const risingTrend = (mom.delta != null && mom.delta >= 2) || recentGain >= 10
      || (mom.slopePerWeek != null && mom.slopePerWeek >= 2);
    return {
      id: r.id, slug: r.slug, name: r.name, rank: r.rank,
      previousRank: r.previous_rank ?? null, score: r.score,
      consensus: m.consensus, meanRate: m.meanRate, spread: m.spread,
      topSurfaces: m.topSurfaces || [],
      badges, cells: m.cells,
      momentum: mom, risingTrend,
      history: points,
      sources: entitySources.slice(0, 6),
      sourcesTotal: sourceTotal,
      sourcesOmitted: { domains: omittedSources.length,
        answers: omittedSources.reduce((sum, x) => sum + x.answers, 0) },
      sourceConcentration,
    };
  });

  // 합의도 순위 역전: 종합 순위보다 합의도 순위가 뚜렷이 앞설 때만 표시
  const byConsensus = entities.filter((e) => e.consensus != null)
    .slice().sort((a, b) => b.consensus - a.consensus || a.rank - b.rank);
  byConsensus.forEach((e, i) => { e.consensusRank = i + 1; });
  for (const e of entities) {
    if (e.consensusRank != null && e.consensusRank <= 5 && e.rank - e.consensusRank >= 2) {
      e.badges.push({ type: "consensus-inversion", label: "합의도 역전 ↑" });
    }
    e.summary = anatomySummary(e);
  }

  return {
    category: {
      key: rankings.category.key, name: rankings.category.name_ko,
      total: rankings.total,
    },
    weekStart: rankings.week_start,
    previousWeek: rankings.previous_week,
    methodologyVersion: rankings.methodology_version,
    window: withWeeks(matrix.window || graph.window || null),
    surfaces: surfaces.map((s) => ({ name: s.name, weight: s.weight, role: s.role })),
    sourceBadge: sources.badge,
    sourceTypeShare: sources.typeShare,
    topDomains: sources.topDomains,
    topDomainsOmitted: sources.omittedDomains,
    sourceTotalAnswers: sources.totalAnswers,
    selfCitation: sources.selfCitation,
    entities,
    source: "GenRank.com",
  };
}
