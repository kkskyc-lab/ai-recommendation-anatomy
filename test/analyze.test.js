import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeMatrixRow, momentum, historyByEntity, sourceProfile, buildReport, normalizeDomain } from "../functions/_lib/analyze.js";

const surfaces = [
  { model_id: "a", name: "AI-A", weight: 25 },
  { model_id: "b", name: "AI-B", weight: 23 },
  { model_id: "c", name: "AI-C", weight: 19 },
];
const row = (mentions) => ({
  cells: mentions.map((m, i) => ({ model_id: surfaces[i].model_id, trials: 28, mentions: m })),
});

test("고르게 많이 언급되면 합의도가 높고 편향 배지가 없다", () => {
  const r = analyzeMatrixRow(row([14, 14, 14]), surfaces);
  assert.equal(r.consensus, 50);
  assert.equal(r.spread, 0);
  assert.ok(r.badges.some((b) => b.type === "even"));
});

test("특정 AI에만 몰리면 합의도가 할인되고 편향 배지가 붙는다", () => {
  const even = analyzeMatrixRow(row([10, 10, 10]), surfaces);
  const skewed = analyzeMatrixRow(row([24, 3, 3]), surfaces);
  assert.ok(skewed.consensus < even.consensus);
  assert.ok(skewed.badges.some((b) => b.type === "strong-on" && b.surface === "AI-A"));
});

test("0% 미언급과 극단 편차 진단 배지", () => {
  const r = analyzeMatrixRow(row([20, 3, 0]), surfaces);
  assert.ok(r.badges.some((b) => b.type === "zero-on" && b.label.includes("미언급(0%)")));
  assert.ok(r.badges.some((b) => b.type === "spread-warn"));
});

test("급상승·하락·신규 신호", () => {
  assert.equal(momentum(2, 7, []).signal, "rising");
  assert.equal(momentum(9, 4, []).signal, "falling");
  assert.equal(momentum(5, 5, []).signal, "steady");
  assert.equal(momentum(5, null, []).signal, "new");
});

test("방법론 메이저 경계에 break 표시", () => {
  const hist = historyByEntity({
    weeks: [
      { week_start: "2026-11-29", methodology_version: "4.3" },
      { week_start: "2026-12-06", methodology_version: "7.0" },
      { week_start: "2026-12-13", methodology_version: "7.1" },
    ],
    points: [
      { week_start: "2026-11-29", entity_id: "e1", rank: 5, score: 10 },
      { week_start: "2026-12-06", entity_id: "e1", rank: 4, score: 12 },
      { week_start: "2026-12-13", entity_id: "e1", rank: 3, score: 13 },
    ],
  });
  const pts = hist.get("e1");
  assert.equal(pts[1].breakBefore, true);
  assert.equal(pts[2].breakBefore, false);
});

test("출처 편중 배지", () => {
  const p = sourceProfile({
    sources: {
      domains: [
        { domain: "blog.naver.com", type: "portal", answers: 365 },
        { domain: "youtube.com", type: "social", answers: 166 },
        { domain: "example.com", type: "other", answers: 40 },
      ],
      links: [{ domain: "blog.naver.com", entity_id: "e1", answers: 30 }],
    },
  });
  assert.equal(p.badge.type, "source-skew");
  assert.equal(p.byEntity.get("e1")[0].type, "portal");
});

test("m. 서브도메인을 기본 도메인으로 병합", () => {
  assert.equal(normalizeDomain("m.blog.naver.com"), "blog.naver.com");
  const p = sourceProfile({
    sources: {
      domains: [
        { domain: "blog.naver.com", type: "portal", answers: 300 },
        { domain: "m.blog.naver.com", type: "portal", answers: 65 },
        { domain: "youtube.com", type: "social", answers: 166 },
      ],
      links: [
        { domain: "blog.naver.com", entity_id: "e1", answers: 20 },
        { domain: "m.blog.naver.com", entity_id: "e1", answers: 10 },
      ],
    },
  });
  assert.equal(p.topDomains[0].domain, "blog.naver.com");
  assert.equal(p.topDomains[0].answers, 365);
  assert.equal(p.byEntity.get("e1").length, 1);
  assert.equal(p.byEntity.get("e1")[0].answers, 30);
});

test("buildReport가 네 응답을 합쳐 지표를 만든다", () => {
  const report = buildReport({
    rankings: {
      category: { key: "k", name_ko: "테스트" }, week_start: "2026-12-20",
      previous_week: "2026-12-13", methodology_version: "7.2", total: 2,
      rankings: [
        { id: "e1", slug: "a", name: "가", rank: 1, score: 100, previous_rank: 4 },
        { id: "e2", slug: "b", name: "나", rank: 2, score: 90, previous_rank: 2 },
      ],
    },
    matrix: {
      window: { from_week: "2026-11-29", to_week: "2026-12-20" }, surfaces,
      rows: [
        { id: "e1", ...row([14, 13, 15]) },
        { id: "e2", ...row([20, 2, 2]) },
      ],
    },
    graph: { window: { from_week: "2026-11-29", to_week: "2026-12-20" }, sources: { domains: [], links: [] } },
    history: { weeks: [], points: [] },
  });
  assert.equal(report.source, "GenRank.com");
  assert.equal(report.entities[0].momentum.signal, "rising");
  assert.ok(report.entities[0].consensus > report.entities[1].consensus);
  assert.equal(report.entities[0].risingTrend, true);
  assert.ok(!report.entities[0].badges.some((b) => b.type === "rising-trend"));
  assert.ok(report.entities[0].summary.length > 0);
});

test("자사 출처 집중·합의도 역전 배지와 1줄 요약", () => {
  const report = buildReport({
    rankings: {
      category: { key: "k", name_ko: "테스트" }, week_start: "2026-12-20",
      previous_week: "2026-12-13", methodology_version: "7.2", total: 3,
      rankings: [
        { id: "e1", slug: "alpha", name: "알파", rank: 1, score: 100, previous_rank: 1 },
        { id: "e2", slug: "beta", name: "베타", rank: 2, score: 90, previous_rank: 2 },
        { id: "e3", slug: "palmtour", name: "팜투어", rank: 3, score: 80, previous_rank: 5 },
      ],
    },
    matrix: {
      window: { from_week: "2026-11-29", to_week: "2026-12-20" }, surfaces,
      rows: [
        { id: "e1", ...row([8, 8, 8]) },
        { id: "e2", ...row([7, 7, 7]) },
        { id: "e3", ...row([18, 18, 18]) },
      ],
    },
    graph: {
      window: { from_week: "2026-11-29", to_week: "2026-12-20" },
      sources: {
        domains: [
          { domain: "palmtour.co.kr", type: "directory", answers: 60 },
          { domain: "blog.naver.com", type: "portal", answers: 40 },
        ],
        links: [
          { domain: "palmtour.co.kr", entity_id: "e3", answers: 60 },
          { domain: "blog.naver.com", entity_id: "e3", answers: 40 },
        ],
      },
    },
    history: { weeks: [], points: [] },
  });
  const palm = report.entities[2];
  assert.equal(palm.consensusRank, 1);
  assert.ok(palm.badges.some((b) => b.label === "자사·단일 출처 집중"));
  assert.ok(palm.badges.some((b) => b.type === "consensus-inversion"));
  assert.equal(palm.risingTrend, true);
  assert.ok(!palm.badges.some((b) => b.type === "rising-trend"));
  assert.ok(palm.summary.includes("palmtour.co.kr"));
});

import { sourceTypeLabel, windowWeeks } from "../functions/_lib/analyze.js";

test("최고 언급률 동점 모델을 모두 묶는다", () => {
  const r = analyzeMatrixRow(row([14, 14, 7]), surfaces);
  assert.deepEqual(r.topSurfaces.map((t) => t.name), ["AI-A", "AI-B"]);
});

test("출처 라벨은 한글로 통일되고 미매핑은 기타", () => {
  assert.equal(sourceTypeLabel("shopping"), "쇼핑");
  assert.equal(sourceTypeLabel("portal"), "포털");
  assert.equal(sourceTypeLabel("unknown-xyz"), "기타");
  const p = sourceProfile({ sources: {
    domains: [{ domain: "shop.example", type: "shopping", answers: 10 },
              { domain: "genrank.com", type: "other", answers: 5 }],
    links: [],
  }});
  assert.equal(p.topDomains[0].typeLabel, "쇼핑");
  assert.equal(p.selfCitation.answers, 5);
  assert.ok(p.badge.title.includes("45%"));
});

test("집계 기간 주 수 계산", () => {
  assert.equal(windowWeeks({ from_week: "2026-11-29", to_week: "2026-12-20" }), 4);
  assert.equal(windowWeeks(null), null);
});

test("출처 집중 요약에 분자/분모 병기, 생략 출처 집계", () => {
  const report = buildReport({
    rankings: { category: { key: "k", name_ko: "테스트" }, week_start: "2026-12-20",
      previous_week: "2026-12-13", methodology_version: "7.2", total: 1,
      rankings: [{ id: "e1", slug: "a", name: "가", rank: 1, score: 1, previous_rank: 1 }] },
    matrix: { window: { from_week: "2026-11-29", to_week: "2026-12-20" }, surfaces,
      rows: [{ id: "e1", ...row([14, 14, 14]) }] },
    graph: { window: null, sources: {
      domains: [{ domain: "x.example", type: "other", answers: 15 },
                { domain: "y.example", type: "other", answers: 20 }],
      links: [{ domain: "x.example", entity_id: "e1", answers: 15 },
              { domain: "y.example", entity_id: "e1", answers: 20 }] } },
    history: { weeks: [], points: [] },
  });
  const e = report.entities[0];
  assert.equal(report.window.weeks, 4);
  assert.ok(e.summary.includes("20/35건, 57.1%"));
  assert.equal(e.sourcesTotal, 35);
});

test("미언급 배지 그룹핑: 1곳은 모델명, 2곳 이상은 단일 배지", () => {
  const one = analyzeMatrixRow(row([20, 3, 0]), surfaces);
  const oneZero = one.badges.filter((b) => b.type === "zero-on");
  assert.equal(oneZero.length, 1);
  assert.equal(oneZero[0].label, "AI-C 미언급(0%)");

  const many = analyzeMatrixRow(row([20, 0, 0]), surfaces);
  const manyZero = many.badges.filter((b) => b.type === "zero-on");
  assert.equal(manyZero.length, 1);
  assert.equal(manyZero[0].label, "AI 2곳 미언급(0%)");
  assert.deepEqual(manyZero[0].surfaces, ["AI-B", "AI-C"]);
});
