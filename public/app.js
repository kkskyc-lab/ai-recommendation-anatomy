"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let categories = [];
let debounce = null;
let currentReport = null;
let sortMode = "rank";

const DEFAULT_CATEGORY_KEY = "services-travel-booking"; // 여행사 및 예약 플랫폼

async function loadCategories() {
  let firstKey = DEFAULT_CATEGORY_KEY;
  try {
    const res = await fetch("/api/categories");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "카테고리를 불러오지 못했습니다.");
    categories = data.categories || [];
    renderQuick();
    const first = categories.find((c) => c.key === DEFAULT_CATEGORY_KEY)
      || categories.filter((c) => c.brands >= 50).sort((a, b) => b.brands - a.brands)[0];
    if (first) firstKey = first.key;
  } catch (e) {
    // 카테고리 목록이 실패해도 대표 카테고리 리포트는 바로 시도합니다.
    setStatus("카테고리 목록을 불러오지 못해 대표 카테고리부터 보여드립니다.");
  }
  // 첫 접속부터 실제 리포트를 자동 로드합니다 (측정 주·출처가 바로 보이도록).
  loadReport(firstKey, { initial: true });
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

function showSuggestions(q) {
  const box = $("suggestions");
  if (!q) { box.hidden = true; box.innerHTML = ""; return; }
  const hits = categories
    .filter((c) => c.name.includes(q) || (c.leaders || []).some((n) => n.includes(q)))
    .sort((a, b) => (b.name.includes(q) - a.name.includes(q)) || b.brands - a.brands)
    .slice(0, 8);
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

async function loadReport(key, { initial = false, attempt = 0 } = {}) {
  setStatus("AI들의 답을 해부하는 중…");
  try {
    const res = await fetch(`/api/report?key=${encodeURIComponent(key)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "리포트를 불러오지 못했습니다.");
    renderReport(data);
    setStatus("");
    $("main").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    if (initial && attempt < 2) {
      setStatus("대표 카테고리 리포트를 다시 불러오는 중…");
      setTimeout(() => loadReport(key, { initial: true, attempt: attempt + 1 }), 4000 * (attempt + 1));
      return;
    }
    setStatus(e.message);
  }
}

function badgeHtml(b) {
  return `<span class="badge ${esc(b.type)}">${esc(b.label)}</span>`;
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
  const surfaces = (e.cells || []).map((c) => `
    <div class="surface">
      <div class="surface-head"><span class="surface-name">${esc(c.surfaceName)}</span>
        <span class="pct">${c.rate}%</span></div>
      <span class="track"><i style="width:${Math.min(100, c.rate)}%"></i></span>
    </div>`).join("");
  const srcs = (e.sources || []).length
    ? e.sources.map((s) => `<b>${esc(s.domain)}</b> ${s.answers}건`).join(" · ")
    : "이 후보로 직접 이어진 출처 기록이 아직 적어요.";
  return `<div class="detail">
    ${e.summary ? `<p class="anatomy-summary">${esc(e.summary)}</p>` : ""}
    <h4>AI 서비스별 언급률 (최근 4주, 질문 중 이 후보가 나온 비율)</h4>
    ${surfaces || `<p class="src">매트릭스 데이터가 없어요.</p>`}
    <h4>순위 추이</h4>
    ${sparkline(e.history)}
    <h4>근거 출처 도메인</h4>
    <p class="src">${srcs}</p>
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
  $("quickSummary").innerHTML = `
    <h3>이 카테고리 3초 해부 요약</h3>
    <p>종합 1위는 <b>${esc(overall.name)}</b>(합의도 ${overall.consensus ?? "-"}점),
    합의도 1위는 <b>${esc(consensusTop.name)}</b>(${consensusTop.consensus}점, 종합 ${consensusTop.rank}위)입니다.
    ${same ? "두 기준이 일치해 AI들의 선택이 한곳으로 모입니다."
      : "종합 순위와 AI 합의도가 갈리니, 아래 카드에서 편차와 출처를 확인해 보세요."}</p>`;
}

function renderCards() {
  const entities = sortedEntities();
  $("cards").innerHTML = entities.map((e, i) => `
    <article class="card">
      <button type="button" class="card-head" data-i="${i}" aria-expanded="${i === 0}">
        <span class="rank"><small>종합</small>${e.rank}</span>
        <span><span class="name">${esc(e.name)}</span><br>
          <span class="momentum ${esc(e.momentum.signal)}">${esc(e.momentum.label)}</span></span>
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
  const win = r.window ? `${r.window.from_week} ~ ${r.window.to_week}` : r.weekStart;
  $("catMeta").textContent =
    `측정 주 ${r.weekStart} 시작 · 언급률 창 ${win} · 후보 ${r.category.total}곳 중 상위 ${r.entities.length}곳 · 출처: GenRank.com`;
  $("sourceBadge").innerHTML = badgeHtml(r.sourceBadge);
  $("measureLine").textContent =
    `측정 주: ${r.weekStart} 시작 (전주 ${r.previousWeek || "-"}), 방법론 ${r.methodologyVersion || "-"} · 출처: GenRank.com`;
  renderQuickSummary(r);
  renderCards();

  const typeLabel = { portal: "포털", social: "소셜·영상", directory: "디렉터리·공식", other: "기타" };
  $("domainList").innerHTML = (r.topDomains || []).map((d) =>
    `<div class="domain"><b>${esc(d.domain)}</b><span>${esc(typeLabel[d.type] || d.type)} · 답변 ${d.answers}건</span></div>`
  ).join("") || `<p class="src">출처 데이터가 없어요.</p>`;
}

loadCategories();
