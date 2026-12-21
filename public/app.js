"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let categories = [];
let debounce = null;
let currentReport = null;
let currentKey = null;
let sortMode = "rank";
const inflight = new Map();

const DEFAULT_CATEGORY_KEY = "services-travel-booking"; // 여행사 및 예약 플랫폼
const CATEGORIES_TTL_MS = 24 * 3600 * 1000;
const REPORT_TTL_MS = 12 * 3600 * 1000;

// 브라우저 저장소 캐시: 새로고침해도 버튼·결과가 사라지지 않고,
// 신선한 캐시가 있으면 서버 호출 자체를 하지 않아 API 한도를 아낍니다.
const store = {
  get(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 용량 초과 등 무시 */ } },
};
const fresh = (entry, ttl) => entry && Date.now() - entry.at < ttl;

let alertRetryFn = null;
function showAlert(msg, retryFn) {
  $("alertMsg").textContent = msg;
  alertRetryFn = retryFn || null;
  $("alertRetry").hidden = !retryFn;
  $("alert").hidden = false;
}
function hideAlert() { $("alert").hidden = true; alertRetryFn = null; }
$("alertRetry").addEventListener("click", () => { const fn = alertRetryFn; hideAlert(); if (fn) fn(); });
$("alertClose").addEventListener("click", hideAlert);

async function loadCategories() {
  const lastKey = store.get("anatomy:lastKey") || DEFAULT_CATEGORY_KEY;
  const cachedCats = store.get("anatomy:categories");
  if (cachedCats?.categories?.length) {
    categories = cachedCats.categories;
    renderQuick();
  } else {
    renderQuickFallback();
  }
  // 지난번 보던(또는 대표) 카테고리 결과를 먼저 즉시 보여줍니다.
  const cachedReport = store.get(`anatomy:report:v3:${lastKey}`);
  if (cachedReport?.data) {
    currentKey = lastKey;
    renderReport(cachedReport.data);
    setStatus("");
  }
  if (!fresh(cachedCats, CATEGORIES_TTL_MS)) {
    try {
      const res = await fetch("/api/categories");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "카테고리를 불러오지 못했습니다.");
      categories = data.categories || [];
      store.set("anatomy:categories", { at: Date.now(), categories });
      renderQuick();
    } catch (e) {
      if (!categories.length) {
        showAlert("카테고리 목록을 불러오지 못했어요. " + e.message, loadCategories);
      }
    }
  }
  if (!fresh(cachedReport, REPORT_TTL_MS)) {
    loadReport(lastKey, { initial: !cachedReport });
  }
}

function renderQuickFallback() {
  $("quick").innerHTML =
    `<button type="button" data-key="${DEFAULT_CATEGORY_KEY}">여행사 및 예약 플랫폼</button>`;
  $("quick").querySelector("button")
    .addEventListener("click", () => loadReport(DEFAULT_CATEGORY_KEY));
}

const QUICK_WORDS = ["여행사 및 예약", "호텔", "치과", "노트북", "화장품", "배달"];
function renderQuick() {
  const picks = [];
  for (const w of QUICK_WORDS) {
    const hit = categories
      .filter((c) => c.name.includes(w.split(" ")[0]) && c.brands >= 20)
      .sort((a, b) => b.brands - a.brands)[0];
    if (hit && !picks.some((p) => p.key === hit.key)) picks.push(hit);
  }
  $("quick").innerHTML = picks
    .map((c) => `<button type="button" data-key="${esc(c.key)}">${esc(c.name)}</button>`).join("");
  for (const btn of $("quick").querySelectorAll("button")) {
    btn.addEventListener("click", () => loadReport(btn.dataset.key));
  }
}

function setStatus(msg) { $("status").textContent = msg || ""; }

$("q").addEventListener("input", (e) => {
  clearTimeout(debounce);
  const q = e.target.value.trim();
  debounce = setTimeout(() => showSuggestions(q), 180);
});

$("q").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  clearTimeout(debounce);
  const q = e.target.value.trim();
  if (!q) return;
  const first = findHits(q)[0];
  if (first) {
    $("suggestions").hidden = true;
    loadReport(first.key);
  } else {
    showSuggestions(q);
  }
});

function findHits(q) {
  return categories
    .filter((c) => c.name.includes(q) || (c.leaders || []).some((n) => n.includes(q)))
    .sort((a, b) => (b.name.includes(q) - a.name.includes(q)) || b.brands - a.brands)
    .slice(0, 8);
}

function showSuggestions(q) {
  const box = $("suggestions");
  if (!q) { box.hidden = true; box.innerHTML = ""; return; }
  if (!categories.length) {
    box.innerHTML = `<button type="button" disabled>카테고리 목록을 불러오는 중이에요. 잠시 후 다시 검색해 보세요.</button>`;
    box.hidden = false;
    return;
  }
  const hits = findHits(q);
  if (!hits.length) {
    box.innerHTML = `<button type="button" disabled>‘${esc(q)}’ 카테고리를 찾지 못했어요. 다른 말로 검색해 보세요.</button>`;
    box.hidden = false;
    return;
  }
  box.innerHTML = hits.map((c) =>
    `<button type="button" data-key="${esc(c.key)}"><span>${esc(c.name)}</span><span class="n">후보 ${c.brands}곳</span></button>`
  ).join("");
  box.hidden = false;
  for (const btn of box.querySelectorAll("button[data-key]")) {
    btn.addEventListener("click", () => { box.hidden = true; loadReport(btn.dataset.key); });
  }
}

async function loadReport(key, { initial = false, force = false } = {}) {
  if (inflight.has(key)) return inflight.get(key);
  const cached = store.get(`anatomy:report:v3:${key}`);
  if (!force && fresh(cached, REPORT_TTL_MS)) {
    currentKey = key;
    store.set("anatomy:lastKey", key);
    renderReport(cached.data);
    setStatus("");
    hideAlert();
    return;
  }
  if (!currentReport) setStatus("AI들의 답을 해부하는 중…");
  const task = (async () => {
    try {
      const res = await fetch(`/api/report?key=${encodeURIComponent(key)}&v=3`);
      const data = await res.json();
      if (!res.ok) {
        const err = new Error(data.error || "리포트를 불러오지 못했습니다.");
        err.retryAfter = data.retryAfter || null;
        throw err;
      }
      store.set(`anatomy:report:v3:${key}`, { at: Date.now(), data });
      currentKey = key;
      store.set("anatomy:lastKey", key);
      renderReport(data);
      setStatus("");
      hideAlert();
      if (!initial) $("main").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      setStatus("");
      const wait = e.retryAfter ? ` 약 ${e.retryAfter}초 뒤에 다시 시도해 보세요.` : "";
      // 이미 보여주는 결과가 있으면 지우지 않고, 상단에 오류와 재시도만 띄웁니다.
      const prefix = currentReport && currentKey !== key
        ? "선택한 카테고리를 불러오지 못해 이전 결과를 그대로 보여드립니다. "
        : currentReport
          ? "최신 데이터로 바꾸지 못해 저장된 결과를 보여드립니다. "
          : "";
      showAlert(prefix + e.message + wait, () => loadReport(key, { force: true }));
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

function badgeHtml(b) {
  const title = b.title ? ` title="${esc(b.title)}"` : "";
  return `<span class="badge ${esc(b.type)}"${title}>${esc(b.label)}</span>`;
}

// 집계 기간 공통 포맷: 상단 메타와 카드 내부가 같은 계산을 씁니다.
function periodOf(r) {
  const w = r?.window;
  if (!w?.from_week || !w?.to_week) return { range: r?.weekStart || "-", weeks: null, label: "집계 기간" };
  let weeks = w.weeks ?? null;
  if (weeks == null) {
    const diff = Date.parse(w.to_week) - Date.parse(w.from_week);
    weeks = Number.isFinite(diff) && diff >= 0 ? Math.round(diff / (7 * 24 * 3600 * 1000)) + 1 : null;
  }
  return { range: `${w.from_week} ~ ${w.to_week}`, weeks,
    label: weeks ? `최근 ${weeks}주 (${w.from_week} ~ ${w.to_week})` : `${w.from_week} ~ ${w.to_week}` };
}

function sparkline(points) {
  const pts = (points || []).filter((p) => p.rank != null);
  if (pts.length < 2) return `<p class="src">추이를 그릴 만큼 측정 주가 쌓이지 않았어요.</p>`;
  const w = 640, h = 92, pad = 8, topPad = 26, bottomPad = 18;
  const ranks = pts.map((p) => p.rank);
  const min = Math.min(...ranks), max = Math.max(...ranks);
  const x = (i) => pad + (i * (w - pad * 2)) / (pts.length - 1);
  // 상단에 라벨 전용 여백을 고정 확보해 추이 선이 어떤 순위에서도 라벨과 겹치지 않게 합니다.
  const y = (r) => topPad + ((r - min) / Math.max(1, max - min)) * (h - topPad - bottomPad);
  // 방법론 경계(breakBefore)에서 선을 끊어 구간별로 그림
  const segments = [];
  let seg = [];
  pts.forEach((p, i) => {
    if (p.breakBefore && seg.length) { segments.push(seg); seg = []; }
    seg.push(`${x(i).toFixed(1)},${y(p.rank).toFixed(1)}`);
  });
  if (seg.length) segments.push(seg);
  const breaks = pts.map((p, i) => {
    if (!p.breakBefore) return "";
    const bx = x(i);
    const nearRight = bx > w - 120;
    const tx = nearRight ? bx - 4 : bx + 4;
    const anchor = nearRight ? ` text-anchor="end"` : "";
    return `<line class="break" x1="${bx}" y1="16" x2="${bx}" y2="${h - bottomPad}"/><text class="break-label" x="${tx}" y="12"${anchor}>측정 방식 변경</text>`;
  }).join("");
  const lines = segments.filter((s) => s.length > 1)
    .map((s) => `<polyline points="${s.join(" ")}"/>`).join("");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" role="img" aria-label="순위 추이">
    ${lines}${breaks}
    <text x="${pad}" y="${h - 2}">${esc(pts[0].week)} · ${pts[0].rank}위</text>
    <text x="${w - pad}" y="${h - 2}" text-anchor="end">${esc(pts[pts.length - 1].week)} · ${pts[pts.length - 1].rank}위</text>
  </svg>`;
}

function detailHtml(e) {
  // 언급률이 낮은 분산 카테고리에서도 차이가 보이도록 카드 최고 언급률 대비 상대 길이로 그립니다.
  const maxRate = Math.max(0, ...(e.cells || []).map((c) => c.rate || 0));
  const surfaces = (e.cells || []).map((c) => `
    <div class="surface">
      <div class="surface-head"><span class="surface-name">${esc(c.surfaceName)}</span>
        <span class="pct">${c.rate}%</span></div>
      <span class="track"><i style="width:${maxRate > 0 ? Math.min(100, (c.rate / maxRate) * 100) : 0}%"></i></span>
    </div>`).join("");
  const omitted = e.sourcesOmitted?.answers > 0
    ? ` · 외 ${e.sourcesOmitted.answers}건 (${e.sourcesOmitted.domains}개 도메인)` : "";
  const srcs = (e.sources || []).length
    ? e.sources.map((s) => `<b>${esc(s.domain)}</b>${s.selfCitation ? " (GenRank 자체 인용)" : ""} ${s.answers}건`).join(" · ") + omitted
    : "이 후보로 직접 이어진 출처 기록이 아직 적어요.";
  const tops = e.topSurfaces || [];
  const topLine = tops.length
    ? `<p class="src">최고 언급률: <b>${tops.map((t) => esc(t.name)).join(" · ")}</b> ${tops[0].rate}%${tops.length >= 2 ? " (동점)" : ""}</p>` : "";
  const period = periodOf(currentReport);
  return `<div class="detail">
    ${e.summary ? `<p class="anatomy-summary">${esc(e.summary)}</p>` : ""}
    <h4>AI 서비스별 언급률 (${esc(period.label)}, 질문 중 이 후보가 나온 비율) (막대는 최고 언급률 대비 상대 길이)</h4>
    ${topLine}
    ${surfaces || `<p class="src">매트릭스 데이터가 없어요.</p>`}
    <h4>순위 추이</h4>
    ${sparkline(e.history)}
    <h4>근거 출처 도메인</h4>
    <p class="src">${srcs}</p>
    <p class="src fine">후보별 출처는 해당 후보가 언급된 답변 전체의 도메인 집계입니다.</p>
  </div>`;
}

function sortedEntities() {
  const list = [...(currentReport?.entities || [])];
  if (sortMode === "consensus") {
    list.sort((a, b) => (b.consensus ?? -1) - (a.consensus ?? -1) || a.rank - b.rank);
  } else if (sortMode === "spread") {
    list.sort((a, b) => (b.spread ?? -1) - (a.spread ?? -1) || a.rank - b.rank);
  } else {
    list.sort((a, b) => a.rank - b.rank);
  }
  return list;
}

function renderQuickSummary(r) {
  const overall = [...r.entities].sort((a, b) => a.rank - b.rank)[0];
  const consensusTop = r.entities.filter((e) => e.consensus != null)
    .slice().sort((a, b) => b.consensus - a.consensus || a.rank - b.rank)[0];
  if (!overall || !consensusTop) { $("quickSummary").innerHTML = ""; return; }
  const same = overall.id === consensusTop.id;
  // 1위가 일치해도 합의도가 낮거나 미언급 AI가 있으면 "한곳으로 모인다"고 단정하지 않습니다.
  const dispersed = same && ((overall.consensus ?? 0) < 20
    || (overall.badges || []).some((b) => b.type === "zero-on"));
  $("quickSummary").innerHTML = `
    <h3>이 카테고리 3초 해부 요약</h3>
    ${dispersed
      ? `<p>종합·합의도 1위 모두 <b>${esc(overall.name)}</b>(${overall.consensus ?? "-"}점)입니다.
         종합·합의도 1위는 일치하지만, 후보가 많아 AI별 편차가 남아 있습니다.</p>`
      : same
      ? `<p>종합·합의도 1위 모두 <b>${esc(overall.name)}</b>(${overall.consensus ?? "-"}점)입니다.
         두 기준이 일치해 AI들의 선택이 한곳으로 모입니다.</p>`
      : `<p>종합 1위는 <b>${esc(overall.name)}</b>(합의도 ${overall.consensus ?? "-"}점),
         합의도 1위는 <b>${esc(consensusTop.name)}</b>(${consensusTop.consensus}점, 종합 ${consensusTop.rank}위)입니다.
         종합 순위와 AI 합의도가 갈리니, 아래 카드에서 편차와 출처를 확인해 보세요.</p>`}`;
}

function renderCards() {
  const entities = sortedEntities();
  $("cards").innerHTML = entities.map((e, i) => `
    <article class="card">
      <button type="button" class="card-head" data-i="${i}" aria-expanded="${i === 0}">
        <span class="rank"><small>종합</small>${e.rank}</span>
        <span><span class="name">${esc(e.name)}</span><br>
          <span class="momentum ${esc(e.momentum.signal)}">${esc(e.momentum.label)}</span>
          ${sortMode === "spread" && e.spread != null
            ? `<span class="spread-value">편차 ${e.spread}%p</span>` : ""}</span>
        <span class="score"><b>${e.consensus ?? "-"}</b><span>합의도 점수</span></span>
      </button>
      <div class="bar"><i style="width:${e.consensus ?? 0}%"></i></div>
      <div class="badges">${(e.badges || []).map(badgeHtml).join("")}</div>
      <div class="detail-slot"${i === 0 ? "" : " hidden"}>${detailHtml(e)}</div>
    </article>`).join("");

  for (const head of $("cards").querySelectorAll(".card-head")) {
    head.addEventListener("click", () => {
      const slot = head.parentElement.querySelector(".detail-slot");
      const open = slot.hidden;
      slot.hidden = !open;
      head.setAttribute("aria-expanded", String(open));
    });
  }
}

for (const btn of document.querySelectorAll(".sort-bar button[data-sort]")) {
  btn.addEventListener("click", () => {
    sortMode = btn.dataset.sort;
    for (const b of document.querySelectorAll(".sort-bar button[data-sort]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    if (currentReport) renderCards();
  });
}

function renderReport(r) {
  currentReport = r;
  $("main").hidden = false;
  $("catName").textContent = r.category.name;
  const period = periodOf(r);
  $("catMeta").textContent =
    `측정 주 ${r.weekStart} 시작 · 언급률 집계 기간 ${period.range}${period.weeks ? ` (최근 ${period.weeks}주)` : ""} · 후보 ${r.category.total}곳 중 상위 ${r.entities.length}곳 · 출처: GenRank.com`;
  $("sourceBadge").innerHTML = badgeHtml(r.sourceBadge);
  $("measureLine").textContent =
    `측정 주: ${r.weekStart} 시작 (전주 ${r.previousWeek || "-"}), 방법론 ${r.methodologyVersion || "-"}`;
  renderQuickSummary(r);
  renderCards();

  const omitted = r.topDomainsOmitted?.answers > 0
    ? `<div class="domain"><b>그 외 출처</b><span>외 ${r.topDomainsOmitted.answers}건 (${r.topDomainsOmitted.domains}개 도메인)</span></div>` : "";
  $("domainList").innerHTML = ((r.topDomains || []).map((d) =>
    `<div class="domain"><b>${esc(d.domain)}${d.selfCitation ? " (GenRank 자체 인용)" : ""}</b><span>${esc(d.typeLabel || "기타")} · 답변 ${d.answers}건</span></div>`
  ).join("") + omitted) || `<p class="src">출처 데이터가 없어요.</p>`;
  $("sourceNote").textContent =
    "후보별 출처는 해당 후보가 언급된 답변 전체의 도메인 집계입니다."
    + (r.selfCitation ? ` genrank.com은 GenRank 자체 인용으로 따로 구분했습니다 (${r.selfCitation.answers}건).` : "");
}

const toTop = $("toTop");
addEventListener("scroll", () => { toTop.hidden = scrollY < 600; }, { passive: true });
toTop.addEventListener("click", () => scrollTo({ top: 0, behavior: "smooth" }));

loadCategories();
