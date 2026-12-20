// 핵심 분석 로직. 모든 지표는 GenRank API 응답(rankings/matrix/graph/history)에서 계산합니다.
// 순위 변화 + AI 서비스별 차이 + 출처, 세 축을 결합합니다.

const round1 = (n) => Math.round(n * 10) / 10;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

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
    return { consensus: 0, meanRate: 0, spread: 0, badges: [], cells };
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
    for (const c of scored) {
      const r = c.rate / 100;
      if (c.mentions === 0) {
        badges.push({ type: "zero-on", label: `${c.surfaceName} 미언급(0%)`, surface: c.surfaceName });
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
  return { consensus, meanRate: round1(weightedMean * 100), spread: round1(spread * 100), badges, cells };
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
      domain, type: typeByDomain.get(domain) || "other", answers: link.answers || 0,
    });
  }
  for (const [id, perDomain] of byEntity) {
    byEntity.set(id, [...perDomain.values()].sort((a, b) => b.answers - a.answers));
  }

  const totalAnswers = domains.reduce((s, d) => s + d.answers, 0);
  const byType = {};
  for (const d of domains) byType[d.type] = (byType[d.type] || 0) + d.answers;
  const typeShare = Object.entries(byType)
    .map(([type, answers]) => ({ type, answers, share: totalAnswers ? round1((answers / totalAnswers) * 100) : 0 }))
    .sort((a, b) => b.answers - a.answers);
  const top = typeShare[0];
  const typeLabel = { portal: "포털 중심", social: "소셜·영상 중심", directory: "디렉터리·공식 중심", other: "기타 출처 중심" };
  const badge = top && top.share >= 45
    ? { type: "source-skew", label: `출처 ${typeLabel[top.type] || top.type} ${top.share}%` }
    : { type: "source-even", label: "출처 고르게 분산" };
  return { byEntity, topDomains: domains.slice(0, 10), typeShare, badge };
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
  const zero = (e.badges || []).filter((b) => b.type === "zero-on");
  const strong = (e.badges || []).find((b) => b.type === "strong-on");
  const weak = (e.badges || []).find((b) => b.type === "weak-on");
  if (zero.length) parts.push(`${zero.map((b) => b.surface).join("·")}에서는 아직 언급이 없습니다`);
  if ((e.badges || []).some((b) => b.type === "spread-warn")) {
    parts.push(`AI별 언급률 편차가 ${e.spread}%p로 크게 갈립니다`);
  } else if (strong && weak) {
    parts.push(`${strong.surface}에서는 강하고 ${weak.surface}에서는 약합니다`);
  } else if (strong) {
    parts.push(`${strong.surface}에서 특히 강하게 추천됩니다`);
  } else if (weak) {
    parts.push(`${weak.surface}에서는 상대적으로 약합니다`);
  }
  if (e.sourceConcentration && e.sourceConcentration.share >= 40) {
    parts.push(`근거 출처가 ${e.sourceConcentration.domain}에 ${e.sourceConcentration.share}% 몰려 있습니다`);
  }
  if ((e.badges || []).some((b) => b.type === "rising-trend")) {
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

// rankings + matrix + graph + history → 화면용 리포트
export function buildReport({ rankings, matrix, graph, history }) {
  const surfaces = matrix.surfaces || [];
  const matrixById = new Map((matrix.rows || []).map((r) => [r.id, r]));
  const hist = historyByEntity(history);
  const sources = sourceProfile(graph);

  const entities = (rankings.rankings || []).map((r) => {
    const row = matrixById.get(r.id);
    const m = row ? analyzeMatrixRow(row, surfaces)
      : { consensus: null, meanRate: null, spread: null, badges: [], cells: [] };
    const points = hist.get(r.id) || [];
    // 기울기는 마지막 방법론 구간 안에서만
    const lastBreak = points.map((p, i) => (p.breakBefore ? i : -1)).reduce((a, b) => Math.max(a, b), 0);
    const recentPoints = points.slice(lastBreak);
    const entitySources = sources.byEntity.get(r.id) || [];
    const sourceTotal = entitySources.reduce((s, x) => s + x.answers, 0);
    const topSource = entitySources[0] || null;
    const sourceConcentration = topSource && sourceTotal > 0 ? {
      domain: topSource.domain,
      share: round1((topSource.answers / sourceTotal) * 100),
      brandDomain: isBrandDomain(r.name, r.slug, topSource.domain),
    } : null;
    const badges = [...m.badges];
    if (sourceConcentration && sourceConcentration.share >= 40 && sourceConcentration.brandDomain) {
      badges.push({ type: "source-concentrated", label: "자사·단일 출처 집중" });
    } else if (sourceConcentration && sourceConcentration.share >= 55) {
      badges.push({ type: "source-concentrated", label: "단일 출처 집중" });
    }
    const mom = momentum(r.rank, r.previous_rank ?? null, recentPoints);
    const recentGain = recentPoints.length >= 2
      ? recentPoints[0].rank - recentPoints[recentPoints.length - 1].rank : 0;
    if ((mom.delta != null && mom.delta >= 2) || recentGain >= 10 || (mom.slopePerWeek != null && mom.slopePerWeek >= 2)) {
      badges.push({ type: "rising-trend", label: "상승세" });
    }
    return {
      id: r.id, slug: r.slug, name: r.name, rank: r.rank,
      previousRank: r.previous_rank ?? null, score: r.score,
      consensus: m.consensus, meanRate: m.meanRate, spread: m.spread,
      badges, cells: m.cells,
      momentum: mom,
      history: points,
      sources: entitySources.slice(0, 6),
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
    window: matrix.window || graph.window || null,
    surfaces: surfaces.map((s) => ({ name: s.name, weight: s.weight, role: s.role })),
    sourceBadge: sources.badge,
    sourceTypeShare: sources.typeShare,
    topDomains: sources.topDomains,
    entities,
    source: "GenRank.com",
  };
}
