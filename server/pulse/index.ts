// Pulse: hub-wide situational awareness, omnisearch across every module, daily focus priorities,
// and a self-feeding living Epiphany command-center artifact (`Miracle Pulse`) updated via Scroll events.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Actor, ScrollEvent } from '../../shared/types.ts'
import type { Core } from '../core/core.ts'
import { SYSTEM } from '../core/scroll.ts'
import { isOwner } from '../core/sigil.ts'
import { ToolError } from '../core/tools.ts'
import { voiceUserOf } from '../orison/sharing.ts'

const PULSE_STYLE_REV = 2
const PULSE_THEME = 'analavos'

function escHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!
  ))
}

const CANONICAL_OFFICES = [
  'The Midnight Office',
  'Matins',
  'The First Hour',
  'The Third Hour',
  'The Sixth Hour',
  'The Ninth Hour',
  'Vespers',
  'Compline',
]

function canonicalOfficeFor(iso: string): string {
  const d = new Date(iso)
  const h = Number.isFinite(d.getHours()) ? d.getHours() : 0
  return CANONICAL_OFFICES[Math.floor(h / 3) % 8]
}

function renderPulseObservatoryHtml(datasets: Record<string, any>): string {
  const bootJson = JSON.stringify(datasets).replace(/</g, '\\u003c')
  const meta = datasets.meta ?? {}
  const vitals: any[] = Array.isArray(datasets.vitality) ? datasets.vitality : []
  const focusList: any[] = Array.isArray(datasets.focus) ? datasets.focus : []

  // Server-side initial markup so scriptless ?preview=1 and frame-0 Chromium checks look complete immediately.
  const initialVitalsHtml = vitals
    .map(
      (v) => `<div class="plaque vital ${v.tone ? `t-${escHtml(v.tone)}` : ''}">
        <span class="k">${escHtml(v.label)}</span>
        <strong class="v">${escHtml(v.value)}${v.unit ? `<small> ${escHtml(v.unit)}</small>` : ''}</strong>
        <span class="n">${escHtml(v.note ?? '')}</span>
      </div>`,
    )
    .join('')

  const initialFocusHtml = focusList
    .map(
      (f) => `<li class="focus-item ${f.done ? 'done' : ''}">
        <span class="box">${f.done ? '☒' : '☐'}</span>
        <span class="txt">${escHtml(f.text)}</span>
        ${f.note ? `<em class="tag">${escHtml(f.note)}</em>` : ''}
      </li>`,
    )
    .join('')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Miracle Pulse</title>
<style>
  :root {
    --void: #070607;
    --pitch: #0d0b0c;
    --ash: #151112;
    --char: #241d1f;
    --deep: #050405;
    --seam: #3a3032;
    --bone: #efe6d2;
    --bone-2: #c2b8a2;
    --bone-3: #8b8172;
    --bone-4: #5a5248;
    --bright: #ffffff;
    --blood: #b3261e;
    --ember: #e4482f;
    --gilt: #c9a24a;
    --gilt-soft: rgba(201, 162, 74, 0.14);
    --blood-soft: rgba(179, 38, 30, 0.18);
    --display: "Cormorant Unicase", "Cormorant Garamond", "Palatino Linotype", Palatino, Georgia, serif;
    --body: "Spectral", "Iowan Old Style", "Palatino Linotype", Georgia, serif;
    --mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --r: 3px;
    color-scheme: dark;
  }
  :root[data-skin="plain"] {
    --void: #0e1014;
    --pitch: #13161c;
    --ash: #171b23;
    --char: #232834;
    --deep: #0b0d11;
    --seam: #2d3341;
    --bone: #eceef3;
    --bone-2: #bcc2cf;
    --bone-3: #8a93a6;
    --bone-4: #636b7d;
    --bright: #ffffff;
    --blood: #4a6cf7;
    --ember: #7391ff;
    --gilt: #35b47f;
    --gilt-soft: rgba(53, 180, 127, 0.14);
    --blood-soft: rgba(74, 108, 247, 0.16);
    --display: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --body: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --r: 9px;
  }
  :root[data-skin="plain"][data-shade="light"] {
    --void: #f4f5f8;
    --pitch: #ffffff;
    --ash: #ffffff;
    --char: #e9ecf2;
    --deep: #eceef3;
    --seam: #d6dae3;
    --bone: #151821;
    --bone-2: #3a4152;
    --bone-3: #636c80;
    --bone-4: #8d95a6;
    --bright: #0b0d12;
    --blood: #2f55e6;
    --ember: #2f55e6;
    --gilt: #14804f;
    --gilt-soft: rgba(20, 128, 79, 0.11);
    --blood-soft: rgba(47, 85, 230, 0.11);
    color-scheme: light;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background-color: var(--void);
    color: var(--bone);
    font: 400 14.5px/1.52 var(--body);
    -webkit-font-smoothing: antialiased;
  }
  body {
    background-image:
      radial-gradient(880px 460px at 88% -8%, rgba(179, 38, 30, 0.15), transparent 62%),
      radial-gradient(680px 420px at 4% 108%, rgba(201, 162, 74, 0.06), transparent 60%),
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence baseFrequency='.88' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .94 0 0 0 0 .9 0 0 0 0 .82 0 0 0 .038 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E");
    padding: 18px 20px 36px;
  }
  :root[data-skin="plain"] body { background-image: none; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: var(--char); border-radius: 8px; }

  .wrap { max-width: 1080px; margin: 0 auto; display: grid; gap: 16px; }

  /* Header & canonical office */
  .mast {
    display: grid;
    gap: 6px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--seam);
    position: relative;
  }
  .mast::after {
    content: "";
    position: absolute;
    left: 0; right: 0; bottom: -3px;
    border-bottom: 1px dashed rgba(239, 230, 210, 0.11);
  }
  :root[data-skin="plain"] .mast::after { content: none; }
  .eyebrow {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 12px;
    font: 500 0.68rem var(--display);
    letter-spacing: 0.19em;
    text-transform: uppercase;
    color: var(--bone-3);
  }
  :root[data-skin="plain"] .eyebrow { letter-spacing: 0.05em; font-weight: 600; }
  .eyebrow .office { color: var(--ember); }
  :root[data-skin="plain"] .eyebrow .office,
  :root[data-skin="plain"] .eyebrow .sep-office { display: none; }
  .live-pill {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: 500 0.66rem var(--mono);
    letter-spacing: 0.08em;
    color: var(--bone-2);
    padding: 2px 8px;
    border: 1px solid var(--seam);
    border-radius: 99px;
    background: rgba(13, 11, 12, 0.6);
  }
  .live-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--gilt);
    box-shadow: 0 0 8px var(--gilt);
    animation: breathe 2.4s ease-in-out infinite;
  }
  @keyframes breathe { 50% { opacity: 0.42; } }

  .title-row { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  h1 {
    margin: 0;
    font: 500 1.62rem/1.15 var(--display);
    letter-spacing: 0.08em;
    color: var(--bright);
  }
  :root[data-skin="plain"] h1 { font-weight: 650; letter-spacing: -0.015em; font-size: 1.4rem; }
  .cross-mark { color: var(--blood); font-size: 0.95em; margin-right: 2px; }
  :root[data-skin="plain"] .cross-mark { display: none; }
  .lede {
    margin: 0;
    color: var(--bone-2);
    font-style: italic;
    font-size: 0.96rem;
  }
  :root[data-skin="plain"] .lede { font-style: normal; color: var(--bone-3); font-size: 0.9rem; }

  /* Plaque geometry */
  .plaque {
    position: relative;
    background: linear-gradient(180deg, rgba(21, 17, 18, 0.92), rgba(13, 11, 12, 0.94));
    border: 1px solid var(--seam);
    outline: 1px dashed rgba(239, 230, 210, 0.12);
    outline-offset: -5px;
    border-radius: var(--r);
    padding: 13px 15px;
  }
  :root[data-skin="plain"] .plaque {
    background: var(--ash);
    outline: none;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }
  .plaque::before, .plaque::after {
    content: "";
    position: absolute;
    width: 7px; height: 7px;
    pointer-events: none;
    opacity: 0.55;
    background:
      linear-gradient(var(--blood), var(--blood)) center / 1px 100% no-repeat,
      linear-gradient(var(--blood), var(--blood)) center / 100% 1px no-repeat;
  }
  .plaque::before { top: -4px; left: -4px; }
  .plaque::after { bottom: -4px; right: -4px; }
  :root[data-skin="plain"] .plaque::before,
  :root[data-skin="plain"] .plaque::after { content: none; }

  /* Vitality strip */
  .vitals {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(142px, 1fr));
    gap: 10px;
  }
  .vital { display: grid; gap: 3px; padding: 11px 14px; }
  .vital .k {
    font: 500 0.62rem var(--display);
    letter-spacing: 0.17em;
    text-transform: uppercase;
    color: var(--bone-3);
  }
  :root[data-skin="plain"] .vital .k { letter-spacing: 0.05em; font-weight: 600; }
  .vital .v {
    font: 500 1.48rem/1.15 var(--body);
    color: var(--bright);
    font-variant-numeric: tabular-nums;
  }
  .vital .v small { font: 400 0.72rem var(--mono); color: var(--bone-3); }
  .vital .n { font: 400 0.76rem var(--mono); color: var(--bone-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vital.t-warn { border-color: rgba(201, 162, 74, 0.55); }
  .vital.t-warn .v { color: var(--gilt); }
  .vital.t-bad { border-color: var(--blood); box-shadow: inset 2px 0 0 var(--ember); }
  .vital.t-bad .v { color: var(--ember); }
  .vital.t-good .n { color: var(--gilt); }

  /* Section rules */
  .sec-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 10px;
    font: 500 0.74rem var(--display);
    letter-spacing: 0.18em;
    text-transform: uppercase;
    color: var(--bone-2);
  }
  :root[data-skin="plain"] .sec-head { letter-spacing: 0.05em; font-weight: 650; }
  .sec-head::before { content: "✠"; color: var(--blood); font-size: 0.82rem; }
  :root[data-skin="plain"] .sec-head::before { content: none; }
  .sec-head::after {
    content: "";
    flex: 1;
    height: 1px;
    background: linear-gradient(90deg, var(--seam), transparent);
  }
  .sec-head small {
    font: 500 0.66rem var(--mono);
    letter-spacing: 0.04em;
    color: var(--bone-4);
    text-transform: none;
  }

  /* Main two-column grid */
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr);
    gap: 14px;
    align-items: start;
  }
  .col { display: grid; gap: 14px; min-width: 0; }
  @media (max-width: 760px) { .columns { grid-template-columns: minmax(0, 1fr); } }

  /* Interactive Focus Checklist */
  .focus-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  .focus-item {
    display: flex;
    align-items: baseline;
    gap: 9px;
    padding: 6px 8px;
    border-bottom: 1px solid rgba(58, 48, 50, 0.45);
    transition: background 0.12s;
  }
  .focus-item:last-child { border-bottom: 0; }
  .focus-item.interactive { cursor: pointer; border-radius: 2px; }
  .focus-item.interactive:hover { background: rgba(239, 230, 210, 0.045); }
  .focus-item .box {
    font-family: var(--mono);
    font-size: 0.92rem;
    color: var(--ember);
    flex: none;
    user-select: none;
  }
  .focus-item.done .box { color: var(--gilt); }
  .focus-item .txt { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .focus-item.done .txt { color: var(--bone-3); text-decoration: line-through; text-decoration-color: var(--bone-4); }
  .focus-item .tag {
    font: 500 0.64rem var(--mono);
    font-style: normal;
    color: var(--bone-3);
    border: 1px solid var(--seam);
    padding: 1px 6px;
    border-radius: 99px;
    white-space: nowrap;
  }
  .focus-item .del {
    opacity: 0;
    background: none;
    border: 0;
    color: var(--bone-4);
    cursor: pointer;
    padding: 0 4px;
    font: 0.85rem var(--mono);
  }
  .focus-item:hover .del { opacity: 1; }
  .focus-item .del:hover { color: var(--ember); }

  .focus-form {
    display: flex;
    gap: 7px;
    margin-top: 10px;
    padding-top: 9px;
    border-top: 1px dashed var(--seam);
  }
  .focus-form input {
    flex: 1;
    min-width: 0;
    background: rgba(5, 4, 5, 0.55);
    border: 1px solid var(--seam);
    color: var(--bone);
    padding: 5px 9px;
    font: inherit;
    font-size: 0.86rem;
    border-radius: 2px;
  }
  :root[data-skin="plain"] .focus-form input { background: var(--void); border-radius: 6px; }
  .focus-form input::placeholder { color: var(--bone-4); font-style: italic; }
  .focus-form input:focus { outline: none; border-color: var(--gilt); }
  .focus-form button {
    background: var(--char);
    color: var(--bone);
    border: 1px solid var(--seam);
    padding: 5px 11px;
    font: 500 0.72rem var(--display);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    cursor: pointer;
    border-radius: 2px;
  }
  :root[data-skin="plain"] .focus-form button { letter-spacing: 0.03em; border-radius: 6px; }
  .focus-form button:hover { border-color: var(--ember); background: var(--blood); color: #fff; }

  /* Ladders / Projects */
  .ladders { display: grid; gap: 11px; }
  .ladder-row { display: grid; gap: 4px; }
  .ladder-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .ladder-top b { font-weight: 600; color: var(--bright); }
  .ladder-top span { font: 500 0.72rem var(--mono); color: var(--bone-3); font-variant-numeric: tabular-nums; }
  .bar-track {
    height: 5px;
    background: var(--char);
    border-radius: 2px;
    overflow: hidden;
    position: relative;
  }
  .bar-fill {
    height: 100%;
    background: linear-gradient(90deg, var(--blood), var(--gilt));
    transition: width 0.5s ease;
  }
  .ladder-next {
    font-size: 0.8rem;
    color: var(--bone-3);
    display: flex;
    gap: 6px;
    align-items: baseline;
  }
  .ladder-next code {
    font: 500 0.7rem var(--mono);
    color: var(--gilt);
    background: var(--gilt-soft);
    padding: 0 5px;
    border-radius: 2px;
  }

  /* Altar & Errands table */
  .queue { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
  .q-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 9px;
    align-items: baseline;
    padding: 6px 0;
    border-bottom: 1px solid rgba(58, 48, 50, 0.45);
    font-size: 0.88rem;
  }
  .q-row:last-child { border-bottom: 0; }
  .q-title { min-width: 0; overflow-wrap: anywhere; color: var(--bone); }
  .q-scope { font: 400 0.72rem var(--mono); color: var(--bone-4); }
  .state {
    font: 600 0.6rem var(--mono);
    letter-spacing: 0.1em;
    text-transform: uppercase;
    padding: 2px 6px;
    border: 1px solid currentColor;
    border-radius: 2px;
    color: var(--bone-3);
    white-space: nowrap;
  }
  .st-working { color: var(--ember); }
  .st-review_ready, .st-open { color: var(--gilt); }
  .st-gated, .st-blocked, .st-failed { color: #fff; background: var(--blood); border-color: var(--blood); }
  .st-ok { color: var(--gilt); border-color: rgba(201, 162, 74, 0.45); }

  /* Watchtower diamonds */
  .towers {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 6px 12px;
  }
  .tile {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.83rem;
    padding: 3px 0;
    min-width: 0;
  }
  .pip {
    width: 7px; height: 7px;
    background: var(--bone-2);
    transform: rotate(45deg);
    flex: none;
  }
  .tile.w-ok .pip { background: var(--gilt); }
  .tile.w-warn .pip { background: var(--ember); }
  .tile.w-down .pip { background: var(--blood); box-shadow: 0 0 8px var(--ember); animation: breathe 0.9s infinite; }
  .tile span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bone-2); }
  .tile b { font: 500 0.7rem var(--mono); color: var(--bone-3); }

  /* Prayer-rope Scroll timeline */
  .rope {
    list-style: none;
    margin: 0;
    padding: 0 0 0 2px;
    position: relative;
    display: grid;
    gap: 8px;
  }
  .rope::before {
    content: "";
    position: absolute;
    left: 7px;
    top: 6px;
    bottom: 6px;
    border-left: 1px dashed var(--seam);
  }
  .rope li {
    display: grid;
    grid-template-columns: 13px auto minmax(0, 1fr);
    gap: 8px;
    align-items: baseline;
    font-size: 0.84rem;
    position: relative;
  }
  .knot {
    width: 11px; height: 11px;
    border-radius: 50%;
    border: 1.5px solid var(--bone-3);
    background: var(--void);
    position: relative;
    top: 1px;
  }
  .rope li:first-child .knot { border-color: var(--ember); background: var(--blood); }
  .rope time { font: 500 0.68rem var(--mono); color: var(--bone-4); }
  .rope .sum { color: var(--bone-2); min-width: 0; overflow-wrap: anywhere; }
  .empty-note { color: var(--bone-4); font-style: italic; font-size: 0.86rem; margin: 0; }
</style>
</head>
<body>
  <div class="wrap">
    <header class="mast">
      <div class="eyebrow">
        <span class="office" id="office">${escHtml(meta.office || canonicalOfficeFor(meta.now || new Date().toISOString()))}</span>
        <span class="sep-office">·</span>
        <time id="today">${escHtml(meta.dateLabel || meta.today || '')}</time>
        <span class="live-pill"><i class="live-dot"></i><span id="sync-label">reading the Scroll</span></span>
      </div>
      <div class="title-row">
        <h1><span class="cross-mark">✠</span>Miracle Pulse</h1>
      </div>
      <p class="lede" id="headline">${escHtml(meta.headline || 'Observing decisions, focus, ladders, and watchtowers.')}</p>
    </header>

    <section class="vitals" id="vitals">${initialVitalsHtml}</section>

    <div class="columns">
      <div class="col">
        <section class="plaque">
          <h2 class="sec-head"><span>Today’s Focus</span><small id="focus-count"></small></h2>
          <ul class="focus-list" id="focus-list">${initialFocusHtml}</ul>
          <form class="focus-form" id="focus-form" style="display:none">
            <input id="focus-input" type="text" placeholder="Set an intention for today…" maxlength="140" />
            <button type="submit">Keep</button>
          </form>
        </section>

        <section class="plaque">
          <h2 class="sec-head"><span>Altar &amp; Errands in Flight</span></h2>
          <ul class="queue" id="decisions-list"></ul>
        </section>

        <section class="plaque">
          <h2 class="sec-head"><span>Reminders &amp; Vigil</span></h2>
          <ul class="focus-list" id="reminders-list"></ul>
        </section>
      </div>

      <div class="col">
        <section class="plaque">
          <h2 class="sec-head"><span>The Ladders</span></h2>
          <div class="ladders" id="ladders-list"></div>
        </section>

        <section class="plaque">
          <h2 class="sec-head"><span>Watchtowers</span></h2>
          <div class="towers" id="towers-list"></div>
        </section>

        <section class="plaque">
          <h2 class="sec-head"><span>The Scroll</span></h2>
          <ol class="rope" id="activity-list"></ol>
        </section>
      </div>
    </div>
  </div>

<script>
(function () {
  var params = new URLSearchParams(location.search);
  var skin = params.get('skin');
  var shade = params.get('shade');
  if (skin === 'plain') {
    document.documentElement.dataset.skin = 'plain';
    if (shade === 'light' || (shade !== 'dark' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches)) {
      document.documentElement.dataset.shade = 'light';
    }
  }

  var state = ${bootJson};
  var canMutateFocus = Boolean(
    window.hub &&
    typeof window.hub.query === 'function' &&
    window.hub.artifact &&
    Array.isArray(window.hub.artifact.capabilities) &&
    window.hub.artifact.capabilities.indexOf('query') >= 0 &&
    !window.hub.artifact.readOnly
  );

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderAll() {
    var m = state.meta || {};
    if (m.office) document.getElementById('office').textContent = m.office;
    if (m.dateLabel || m.today) document.getElementById('today').textContent = m.dateLabel || m.today;
    if (m.headline) document.getElementById('headline').textContent = m.headline;

    var vitals = Array.isArray(state.vitality) ? state.vitality : [];
    document.getElementById('vitals').innerHTML = vitals.map(function (v) {
      return '<div class="plaque vital ' + (v.tone ? 't-' + esc(v.tone) : '') + '">' +
        '<span class="k">' + esc(v.label) + '</span>' +
        '<strong class="v">' + esc(v.value) + (v.unit ? '<small> ' + esc(v.unit) + '</small>' : '') + '</strong>' +
        '<span class="n">' + esc(v.note || '') + '</span>' +
      '</div>';
    }).join('');

    var focus = Array.isArray(state.focus) ? state.focus : [];
    var realFocus = focus.filter(function (f) { return !f.placeholder; });
    var doneCount = realFocus.filter(function (f) { return f.done; }).length;
    document.getElementById('focus-count').textContent = realFocus.length ? (doneCount + '/' + realFocus.length + ' sealed') : '';
    document.getElementById('focus-list').innerHTML = focus.map(function (f) {
      var interactive = canMutateFocus && f.id && !f.placeholder;
      return '<li class="focus-item ' + (f.done ? 'done ' : '') + (interactive ? 'interactive' : '') + '"' +
        (interactive ? ' data-fid="' + esc(f.id) + '"' : '') + '>' +
        '<span class="box">' + (f.done ? '☒' : '☐') + '</span>' +
        '<span class="txt">' + esc(f.text) + '</span>' +
        (f.note ? '<em class="tag">' + esc(f.note) + '</em>' : '') +
        (interactive ? '<button type="button" class="del" data-del="' + esc(f.id) + '" title="Remove">×</button>' : '') +
      '</li>';
    }).join('');

    var formEl = document.getElementById('focus-form');
    if (canMutateFocus) formEl.style.display = 'flex';

    var decisions = Array.isArray(state.decisions) ? state.decisions : [];
    document.getElementById('decisions-list').innerHTML = decisions.map(function (d) {
      var st = String(d.state || 'ok').toLowerCase();
      return '<li class="q-row">' +
        '<span class="state st-' + esc(st) + '">' + esc(st.replace('_', ' ')) + '</span>' +
        '<span class="q-title">' + esc(d.item) + '</span>' +
        '<span class="q-scope">' + esc(d.scope || '') + '</span>' +
      '</li>';
    }).join('');

    var reminders = Array.isArray(state.reminders) ? state.reminders : [];
    document.getElementById('reminders-list').innerHTML = reminders.map(function (r) {
      return '<li class="focus-item ' + (r.done ? 'done' : '') + '">' +
        '<span class="box">' + (r.done ? '✓' : '·') + '</span>' +
        '<span class="txt">' + esc(r.text) + '</span>' +
        (r.note ? '<em class="tag">' + esc(r.note) + '</em>' : '') +
      '</li>';
    }).join('');

    var projs = Array.isArray(state.projects) ? state.projects : [];
    var rungs = Array.isArray(state.ready_rungs) ? state.ready_rungs : [];
    var rungByProj = {};
    rungs.forEach(function (r) { if (r && r.project && r.project !== '—') rungByProj[r.project] = r; });
    document.getElementById('ladders-list').innerHTML = projs.map(function (p) {
      var max = Math.max(1, Number(p.max) || 1);
      var val = Math.max(0, Number(p.value) || 0);
      var pct = Math.min(100, Math.round((val / max) * 100));
      var pName = String(p.name || p.label || '').replace(/\\s*\\(\\d+\\/\\d+\\)$/, '');
      var next = rungByProj[pName];
      return '<div class="ladder-row">' +
        '<div class="ladder-top"><b>' + esc(p.label) + '</b><span>' + pct + '%</span></div>' +
        '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
        (next ? '<div class="ladder-next"><span>Next ready:</span><code>' + esc(next.rung) + '</code><span>' + esc(next.title) + '</span></div>' : '') +
      '</div>';
    }).join('');

    var towers = Array.isArray(state.watchtowers) ? state.watchtowers : [];
    document.getElementById('towers-list').innerHTML = towers.length
      ? towers.map(function (w) {
          return '<div class="tile w-' + esc(w.status || 'ok') + '" title="' + esc(w.detail || w.label) + '">' +
            '<i class="pip"></i><span>' + esc(w.label) + '</span><b>' + esc(w.value || w.status) + '</b>' +
          '</div>';
        }).join('')
      : '<p class="empty-note">All watchtowers steady.</p>';

    var act = Array.isArray(state.activity) ? state.activity : [];
    document.getElementById('activity-list').innerHTML = act.length
      ? act.map(function (e) {
          return '<li><i class="knot"></i><time>' + esc(e.at || '') + '</time><span class="sum">' + esc(e.text || e.title) + '</span></li>';
        }).join('')
      : '<p class="empty-note">The Scroll is quiet.</p>';
  }

  document.getElementById('focus-list').addEventListener('click', function (ev) {
    if (!canMutateFocus) return;
    var delBtn = ev.target && ev.target.closest ? ev.target.closest('[data-del]') : null;
    if (delBtn) {
      ev.stopPropagation();
      var delId = delBtn.getAttribute('data-del');
      window.hub.query('focus.remove', { id: delId }).catch(function () {});
      return;
    }
    var row = ev.target && ev.target.closest ? ev.target.closest('[data-fid]') : null;
    if (row) {
      var fid = row.getAttribute('data-fid');
      window.hub.query('focus.toggle', { id: fid }).catch(function () {});
    }
  });

  document.getElementById('focus-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (!canMutateFocus) return;
    var inp = document.getElementById('focus-input');
    var txt = (inp.value || '').trim();
    if (!txt) return;
    inp.value = '';
    window.hub.query('focus.add', { text: txt }).catch(function () {});
  });

  renderAll();

  if (window.hub && window.hub.data && typeof window.hub.data.on === 'function') {
    window.hub.data.on('*', function (val, info) {
      if (info && info.name && val !== undefined) {
        state[info.name] = val;
        document.getElementById('sync-label').textContent = 'live · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        renderAll();
      }
    });
  }
})();
</script>
</body>
</html>`
}

export interface FocusItem {
  id: string
  text: string
  done: boolean
  project?: string
  updatedAt: string
}

export interface OmnisearchItem {
  kind: 'note' | 'library' | 'artifact' | 'project' | 'rung' | 'spec' | 'errand' | 'petition' | 'remembrance' | 'hearth'
  id: string
  title: string
  subtitle: string
  snippet: string
  score: number
  href: string
  project?: string
}

export interface PulseSnapshot {
  now: string
  today: string
  headline: string
  attentionCount: number
  focus: FocusItem[]
  petitions: { id: string; question: string; project?: string; from: string; createdAt: string; undoable: boolean }[]
  errands: {
    working: number
    reviewReady: number
    blocked: number
    queued: number
    items: { id: string; title: string; project: string; state: string; worker: string; updatedAt: string }[]
  }
  projects: {
    id: string
    name: string
    status: string
    dispensation: string
    done: number
    leaves: number
    percent: number
    readyCount: number
    nextReady?: { id: string; title: string }
  }[]
  reminders: { id: string; title: string; kind: string; due?: string; category: string; project?: string }[]
  vigil: { openCount: number; items: { id: number; office: string; title: string; severity: string; project?: string }[] }
  watchtowers: { ok: number; warn: number; down: number; alerts: { id: string; label: string; status: string; detail?: string }[] }
  seraph: {
    provider: string
    reachable: boolean
    cloudFallback?: string
    calls: number
    tokensIn: number
    tokensOut: number
    cloudUsd: number
  }
  briefArtifactId?: string
}

function stripHtmlTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

function todayKey(nowIso: string): string {
  return nowIso.slice(0, 10)
}

function scoreTextMatch(query: string, terms: string[], title: string, subtitle: string, body: string): number {
  const qLow = query.toLowerCase()
  const tLow = title.toLowerCase()
  const sLow = subtitle.toLowerCase()
  const bLow = body.toLowerCase()

  let score = 0
  if (tLow === qLow) score += 120
  else if (tLow.startsWith(qLow)) score += 85
  else if (tLow.includes(qLow)) score += 60

  if (sLow.includes(qLow)) score += 25
  if (bLow.includes(qLow)) score += 30

  let matchedTerms = 0
  for (const term of terms) {
    let hit = false
    if (tLow.includes(term)) { score += 22; hit = true }
    if (sLow.includes(term)) { score += 10; hit = true }
    if (bLow.includes(term)) { score += 8; hit = true }
    if (hit) matchedTerms++
  }
  if (matchedTerms === 0) return 0
  if (terms.length > 1 && matchedTerms === terms.length) score += 25
  return score
}

function excerptAround(text: string, terms: string[], maxLen = 150): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (clean.length <= maxLen) return clean
  const low = clean.toLowerCase()
  let idx = -1
  for (const t of terms) {
    const pos = low.indexOf(t)
    if (pos !== -1 && (idx === -1 || pos < idx)) idx = pos
  }
  if (idx <= 24) return clean.slice(0, maxLen) + '…'
  const start = Math.max(0, idx - 32)
  const slice = clean.slice(start, start + maxLen)
  return (start > 0 ? '…' : '') + slice + (start + maxLen < clean.length ? '…' : '')
}

let activePulseDispose: (() => void) | null = null

export function register(core: Core): void {
  if (activePulseDispose) {
    activePulseDispose()
    activePulseDispose = null
  }

  const pulseDir = join(core.config.dataDir, 'pulse')
  mkdirSync(pulseDir, { recursive: true })
  const statePath = join(pulseDir, 'state.json')

  function readState(): { briefArtifactId?: string; styleRev?: number } {
    if (!existsSync(statePath)) return {}
    try {
      return JSON.parse(readFileSync(statePath, 'utf8')) ?? {}
    } catch {
      return {}
    }
  }

  function writeState(next: { briefArtifactId?: string; styleRev?: number }): void {
    writeFileSync(statePath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  }

  function primaryOwnerUsername(): string | undefined {
    try {
      const users = core.sigil.users.list()
      return users.find((u) => u.role === 'owner' && !u.disabled)?.username
    } catch {
      return undefined
    }
  }

  function focusUserSuffix(actor?: Actor): string {
    const username = voiceUserOf(actor) ?? (actor?.kind === 'you' ? actor.id : undefined)
    if (!username) return ''
    const prim = primaryOwnerUsername()
    if (!prim || prim.toLowerCase() === username.toLowerCase()) return ''
    return `-${username.toLowerCase().replace(/[^a-z0-9._-]/g, '_')}`
  }

  function isHubAdmin(actor?: Actor): boolean {
    if (!actor) return true
    if (isOwner(actor)) return true
    if (actor.kind === 'system') return true
    if (actor.kind === 'agent' && !voiceUserOf(actor)) return true
    return false
  }

  function focusFile(day: string, actor?: Actor): string {
    return join(pulseDir, `focus${focusUserSuffix(actor)}-${day}.json`)
  }

  function readFocus(dayOrActor?: string | Actor, maybeActor?: Actor): FocusItem[] {
    const day = typeof dayOrActor === 'string' ? dayOrActor : todayKey(core.now())
    const actor = typeof dayOrActor === 'string' ? maybeActor : dayOrActor
    const fp = focusFile(day, actor)
    if (!existsSync(fp)) return []
    try {
      const parsed = JSON.parse(readFileSync(fp, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  function setFocus(
    items: Array<string | { id?: string; text: string; done?: boolean; project?: string }>,
    actor?: Actor,
    day = todayKey(core.now()),
  ): FocusItem[] {
    if (!Array.isArray(items)) throw new ToolError('items must be an array of focus priorities', 400)
    const now = core.now()
    const normalized: FocusItem[] = []
    for (let i = 0; i < Math.min(items.length, 15); i++) {
      const raw = items[i]
      if (typeof raw === 'string') {
        const text = raw.trim()
        if (!text) continue
        normalized.push({ id: `f${i + 1}`, text, done: false, updatedAt: now })
      } else if (raw && typeof raw === 'object' && typeof raw.text === 'string' && raw.text.trim()) {
        normalized.push({
          id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `f${i + 1}`,
          text: raw.text.trim(),
          done: Boolean(raw.done),
          ...(typeof raw.project === 'string' && raw.project.trim() ? { project: raw.project.trim() } : {}),
          updatedAt: now,
        })
      }
    }
    writeFileSync(focusFile(day, actor), JSON.stringify(normalized, null, 2) + '\n', 'utf8')
    const doneCount = normalized.filter((f) => f.done).length
    const ownerUser = voiceUserOf(actor) ?? (actor?.kind === 'you' ? actor.id : primaryOwnerUsername())
    core.scroll.append({
      type: 'pulse.focus',
      actor: actor ?? SYSTEM,
      summary: normalized.length
        ? `Updated today's focus (${doneCount}/${normalized.length} complete).`
        : `Cleared today's focus list.`,
      data: { day, count: normalized.length, done: doneCount, ...(ownerUser ? { audience: [ownerUser] } : {}) },
    })
    return normalized
  }

  async function buildSnapshot(actor?: Actor): Promise<PulseSnapshot> {
    const now = core.now()
    const today = todayKey(now)
    const admin = isHubAdmin(actor)
    const effActor = actor ?? SYSTEM
    const focus = readFocus(today, actor)

    // 1. Open Altar Petitions
    let petitions: PulseSnapshot['petitions'] = []
    try {
      const openPets = core.services.altar?.list?.({ state: 'open' }, actor) ?? []
      if (Array.isArray(openPets)) {
        petitions = openPets.slice(0, 20).map((p: any) => ({
          id: String(p.id),
          question: String(p.question ?? ''),
          ...(p.project ? { project: String(p.project) } : {}),
          from: String(p.from?.name ?? p.from?.id ?? 'system'),
          createdAt: String(p.createdAt ?? now),
          undoable: Boolean(p.undoable),
        }))
      }
    } catch { /* optional */ }

    // 2. Errands
    const errands: PulseSnapshot['errands'] = {
      working: 0,
      reviewReady: 0,
      blocked: 0,
      queued: 0,
      items: [],
    }
    if (admin) {
      try {
        const allErrands = core.services.ophanim?.list?.() ?? []
        if (Array.isArray(allErrands)) {
          for (const e of allErrands) {
            if (e.state === 'working') errands.working++
            else if (e.state === 'review_ready') errands.reviewReady++
            else if (e.state === 'blocked' || e.state === 'failed') errands.blocked++
            else if (e.state === 'queued') errands.queued++
          }
          errands.items = allErrands
            .filter((e: any) => ['review_ready', 'blocked', 'working', 'queued', 'failed'].includes(e.state))
            .slice(0, 12)
            .map((e: any) => ({
              id: String(e.id),
              title: String(e.title ?? e.id),
              project: String(e.project ?? ''),
              state: String(e.state),
              worker: String(e.worker ?? 'local'),
              updatedAt: String(e.startedAt ?? e.createdAt ?? now),
            }))
        }
      } catch { /* optional */ }
    }

    // 3. Projects & Ready Rungs
    const projects: PulseSnapshot['projects'] = []
    try {
      const projList = core.services.ladder?.list?.(actor) ?? []
      if (Array.isArray(projList)) {
        for (const p of projList) {
          if (p.status === 'archived') continue
          let nextReady: { id: string; title: string } | undefined
          let readyCount = 0
          try {
            const detail = core.services.ladder?.get?.(p.id)
            if (Array.isArray(detail?.ready)) {
              readyCount = detail.ready.length
              if (detail.ready[0]) {
                nextReady = { id: String(detail.ready[0].id), title: String(detail.ready[0].title) }
              }
            }
          } catch { /* optional */ }
          const leaves = Number(p.stats?.leaves ?? 0)
          const done = Number(p.stats?.done ?? 0)
          projects.push({
            id: String(p.id),
            name: String(p.name ?? p.id),
            status: String(p.status ?? 'active'),
            dispensation: String(p.dispensation ?? 'ask_first'),
            done,
            leaves,
            percent: leaves > 0 ? Math.round((done / leaves) * 100) : 0,
            readyCount,
            ...(nextReady ? { nextReady } : {}),
          })
        }
      }
    } catch { /* optional */ }

    // 4. Note Reminders & Actionable Tasks
    const reminders: PulseSnapshot['reminders'] = []
    try {
      if (core.tools.get('orison.search')) {
        const notes = await core.tools.call('orison.search', { limit: 60 }, { actor: effActor }) as any[]
        if (Array.isArray(notes)) {
          for (const n of notes) {
            if (n.archived) continue
            const due = n.remindAt ?? n.frontmatter?.remind_at ?? n.frontmatter?.due
            const isTask = n.category === 'task' && !n.outcome
            if (due || isTask) {
              reminders.push({
                id: String(n.id),
                title: String(n.title ?? n.id),
                kind: String(n.kind ?? 'thought'),
                ...(typeof due === 'string' ? { due } : {}),
                category: String(n.category ?? 'inbox'),
                ...(n.project ? { project: String(n.project) } : {}),
              })
            }
            if (reminders.length >= 12) break
          }
        }
      }
    } catch { /* optional */ }

    // 5. Vigil Findings (owner / hub admin only)
    const vigil: PulseSnapshot['vigil'] = { openCount: 0, items: [] }
    if (admin) {
      try {
        const hasTable = core.db.prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'vigil_findings'",
        ).get()
        if (hasTable) {
          const rows = core.db.prepare(
            `SELECT id, office, title, severity, project
             FROM vigil_findings
             WHERE closed_at IS NULL
             ORDER BY CASE severity WHEN 'high' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, id DESC
             LIMIT 12`,
          ).all() as any[]
          const countRow = core.db.prepare(
            'SELECT COUNT(*) AS c FROM vigil_findings WHERE closed_at IS NULL',
          ).get() as any
          vigil.openCount = Number(countRow?.c ?? rows.length)
          vigil.items = rows.map((r) => ({
            id: Number(r.id),
            office: String(r.office ?? 'vigil'),
            title: String(r.title ?? ''),
            severity: String(r.severity ?? 'info'),
            ...(r.project ? { project: String(r.project) } : {}),
          }))
        }
      } catch { /* optional */ }
    }

    // 6. Watchtowers (owner / hub admin only)
    const watchtowers: PulseSnapshot['watchtowers'] = { ok: 0, warn: 0, down: 0, alerts: [] }
    if (admin) {
      try {
        const towers = await core.watch.all()
        for (const w of towers) {
          if (w.status === 'ok') watchtowers.ok++
          else if (w.status === 'warn') {
            watchtowers.warn++
            watchtowers.alerts.push({ id: w.id, label: w.label, status: w.status, detail: w.detail })
          } else if (w.status === 'down') {
            watchtowers.down++
            watchtowers.alerts.push({ id: w.id, label: w.label, status: w.status, detail: w.detail })
          }
        }
      } catch { /* optional */ }
    }

    // 7. Seraph
    const st = core.choir.state() as any
    const seraph: PulseSnapshot['seraph'] = admin
      ? {
          provider: String(st.provider ?? 'mock'),
          reachable: Boolean(st.reachable),
          ...(st.cloudFallback ? { cloudFallback: String(st.cloudFallback) } : {}),
          calls: Number(st.today?.calls ?? 0),
          tokensIn: Number(st.today?.tokensIn ?? 0),
          tokensOut: Number(st.today?.tokensOut ?? 0),
          cloudUsd: Number(st.today?.cloudUsd ?? 0),
        }
      : {
          provider: 'miracle',
          reachable: Boolean(st.reachable),
          calls: 0,
          tokensIn: 0,
          tokensOut: 0,
          cloudUsd: 0,
        }

    const attentionCount =
      petitions.length +
      errands.reviewReady +
      errands.blocked +
      watchtowers.down +
      vigil.items.filter((v) => v.severity === 'high' || v.severity === 'warn').length

    const parts: string[] = []
    if (petitions.length > 0) parts.push(`${petitions.length} open ${petitions.length === 1 ? 'decision' : 'decisions'}`)
    if (errands.reviewReady > 0) parts.push(`${errands.reviewReady} ${errands.reviewReady === 1 ? 'errand' : 'errands'} ready for review`)
    if (errands.working > 0) parts.push(`${errands.working} running`)
    if (errands.blocked > 0) parts.push(`${errands.blocked} blocked`)
    if (watchtowers.down > 0) parts.push(`${watchtowers.down} watchtower down`)
    const openFocus = focus.filter((f) => !f.done).length
    if (openFocus > 0) parts.push(`${openFocus} focus ${openFocus === 1 ? 'priority' : 'priorities'} today`)

    const headline = parts.length > 0
      ? `Pulse: ${parts.join(' · ')}.`
      : admin
        ? 'All clear — zero pending decisions, no blocked work, and all watchtowers steady.'
        : 'All clear — nothing urgent waiting on you today.'

    const saved = admin ? readState() : {}
    return {
      now,
      today,
      headline,
      attentionCount,
      focus,
      petitions,
      errands,
      projects,
      reminders,
      vigil,
      watchtowers,
      seraph,
      ...(saved.briefArtifactId ? { briefArtifactId: saved.briefArtifactId } : {}),
    }
  }

  async function omnisearch(rawQuery: string, limit = 20, actor?: Actor): Promise<{ query: string; items: OmnisearchItem[] }> {
    const query = (rawQuery ?? '').trim()
    if (!query) return { query: '', items: [] }
    const cap = Math.min(Math.max(1, Number(limit) || 20), 60)
    const terms = (query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []).filter(Boolean)
    if (terms.length === 0) return { query, items: [] }

    const effActor = actor ?? SYSTEM
    const admin = isHubAdmin(actor)
    const results: OmnisearchItem[] = []

    // 1. All Orison Notes (every kind & category)
    try {
      if (core.tools.get('orison.search')) {
        const notes = await core.tools.call('orison.search', { q: query, limit: 20 }, { actor: effActor }) as any[]
        if (Array.isArray(notes)) {
          for (const n of notes) {
            const sub = `${n.kind ?? 'thought'} · ${n.category ?? 'inbox'}${n.project ? ` · ${n.project}` : ''}`
            const body = String(n.excerpt ?? n.body ?? '')
            const score = Math.max(25, scoreTextMatch(query, terms, String(n.title ?? n.id), sub, body))
            results.push({
              kind: 'note',
              id: String(n.id),
              title: String(n.title ?? n.id),
              subtitle: sub,
              snippet: excerptAround(body, terms),
              score,
              href: `/orison/${String(n.id).split('/').map(encodeURIComponent).join('/')}`,
              ...(n.project ? { project: String(n.project) } : {}),
            })
          }
        }
      }
    } catch { /* optional */ }

    // 2. Scriptorium Library Docs & Transcripts
    try {
      const hits = core.services.scriptorium?.search?.(query, { limit: 15 }, actor) ?? []
      if (Array.isArray(hits)) {
        for (const h of hits) {
          const doc = h.doc
          if (!doc?.id) continue
          const cleanSnippet = stripHtmlTags(String(h.snippet ?? ''))
          const sub = `${h.source ?? doc.source} · ${doc.scope}${h.section ? ` § ${h.section}` : ''}`
          const score = 35 + Math.min(50, Math.round(Number(h.score ?? 1) * 6)) +
            (String(doc.title ?? '').toLowerCase().includes(query.toLowerCase()) ? 35 : 0)
          results.push({
            kind: 'library',
            id: String(doc.id),
            title: String(doc.title ?? doc.path),
            subtitle: sub,
            snippet: cleanSnippet || String(doc.path),
            score,
            href: `/library?doc=${encodeURIComponent(String(doc.id))}`,
          })
        }
      }
    } catch { /* optional */ }

    // 3. Epiphany Artifacts
    try {
      const arts = core.services.epiphany?.list?.(undefined, actor) ?? []
      if (Array.isArray(arts)) {
        for (const a of arts) {
          if (a.archivedAt) continue
          const tags = Array.isArray(a.tags) ? a.tags.join(' ') : ''
          const sub = `artifact · ${a.scope}${a.theme ? ` · ${a.theme}` : ''}`
          const score = scoreTextMatch(query, terms, String(a.title ?? a.id), `${sub} ${tags}`, String(a.summary ?? ''))
          if (score > 0) {
            results.push({
              kind: 'artifact',
              id: String(a.id),
              title: String(a.title ?? a.id),
              subtitle: sub,
              snippet: String(a.summary ?? (tags ? `Tags: ${tags}` : `/a/${a.id}/`)),
              score: score + (a.pinned ? 10 : 0),
              href: `/epiphany/${encodeURIComponent(String(a.id))}`,
              ...(a.scope && a.scope !== 'global' ? { project: String(a.scope) } : {}),
            })
          }
        }
      }
    } catch { /* optional */ }

    // 4. Projects, Plan Rungs, Specs, and Remembrance
    try {
      const projList = core.services.ladder?.list?.(actor) ?? []
      if (Array.isArray(projList)) {
        for (const p of projList) {
          const goals = Array.isArray(p.goals) ? p.goals.join(' · ') : ''
          const pScore = scoreTextMatch(query, terms, String(p.name ?? p.id), String(p.id), goals)
          if (pScore > 0) {
            results.push({
              kind: 'project',
              id: String(p.id),
              title: String(p.name ?? p.id),
              subtitle: `project · ${p.status} · ${p.stats?.done ?? 0}/${p.stats?.leaves ?? 0} done`,
              snippet: excerptAround(goals || (admin ? String(p.path ?? '') : ''), terms),
              score: pScore + 10,
              href: `/ladder/${encodeURIComponent(String(p.id))}`,
              project: String(p.id),
            })
          }
          const detail = core.services.ladder?.get?.(p.id)
          if (detail) {
            for (const n of detail.plan ?? []) {
              const rScore = scoreTextMatch(query, terms, `${n.id} ${n.title}`, p.name, `${n.outcome ?? ''} ${n.body ?? ''}`)
              if (rScore > 0) {
                results.push({
                  kind: 'rung',
                  id: `${p.id}:${n.id}`,
                  title: `${n.id} — ${n.title}`,
                  subtitle: `rung · ${p.name} · ${n.status}`,
                  snippet: excerptAround(n.outcome || n.body || '', terms),
                  score: rScore,
                  href: `/ladder/${encodeURIComponent(String(p.id))}`,
                  project: String(p.id),
                })
              }
            }
            for (const sp of detail.specs ?? []) {
              const mustText = (sp.musts ?? []).map((m: any) => `${m.id}: ${m.text}`).join(' · ')
              const sScore = scoreTextMatch(query, terms, sp.title ?? sp.id, `${p.name} spec`, mustText)
              if (sScore > 0) {
                results.push({
                  kind: 'spec',
                  id: `${p.id}:${sp.id}`,
                  title: `${sp.title || sp.id}`,
                  subtitle: `spec · ${p.name} · ${(sp.musts ?? []).length} musts`,
                  snippet: excerptAround(mustText, terms),
                  score: sScore,
                  href: `/ladder/${encodeURIComponent(String(p.id))}`,
                  project: String(p.id),
                })
              }
            }
            for (const rem of detail.remembrance ?? []) {
              const mScore = scoreTextMatch(query, terms, rem.subject, `${p.name} memory`, rem.body)
              if (mScore > 0) {
                results.push({
                  kind: 'remembrance',
                  id: `${p.id}:${rem.subject}`,
                  title: rem.subject,
                  subtitle: `memory · ${p.name}`,
                  snippet: excerptAround(rem.body, terms),
                  score: mScore,
                  href: `/ladder/${encodeURIComponent(String(p.id))}`,
                  project: String(p.id),
                })
              }
            }
          }
        }
      }
      // Personal Hub Remembrance (per-user!)
      const globalRem = core.services.ladder?.remembrance?.read?.('global', undefined, actor)
      if (Array.isArray(globalRem)) {
        for (const rem of globalRem) {
          const mScore = scoreTextMatch(query, terms, rem.subject, 'personal memory', rem.body)
          if (mScore > 0) {
            results.push({
              kind: 'remembrance',
              id: `global:${rem.subject}`,
              title: rem.subject,
              subtitle: 'personal hub memory',
              snippet: excerptAround(rem.body, terms),
              score: mScore + 8,
              href: '/voice/voice',
            })
          }
        }
      }
    } catch { /* optional */ }

    // 5. Errands (owner / shared projects only)
    if (admin) {
      try {
        const errList = core.services.ophanim?.list?.() ?? []
        if (Array.isArray(errList)) {
          for (const e of errList) {
            const eScore = scoreTextMatch(query, terms, String(e.title ?? e.id), `${e.project} ${e.state}`, `${e.summary ?? ''} ${e.brief ?? ''}`)
            if (eScore > 0) {
              results.push({
                kind: 'errand',
                id: String(e.id),
                title: String(e.title ?? e.id),
                subtitle: `errand · ${e.project} · ${e.state}`,
                snippet: excerptAround(String(e.summary || e.brief || ''), terms),
                score: eScore,
                href: `/errands/${encodeURIComponent(String(e.id))}`,
                project: String(e.project),
              })
            }
          }
        }
      } catch { /* optional */ }
    }

    // 6. Open Petitions
    try {
      const openPets = core.services.altar?.list?.({ state: 'open' }, actor) ?? []
      if (Array.isArray(openPets)) {
        for (const p of openPets) {
          const qScore = scoreTextMatch(query, terms, String(p.question ?? ''), 'decision', String(p.context ?? ''))
          if (qScore > 0) {
            results.push({
              kind: 'petition',
              id: String(p.id),
              title: String(p.question ?? p.id),
              subtitle: `open decision${p.project ? ` · ${p.project}` : ''}`,
              snippet: excerptAround(String(p.context ?? ''), terms),
              score: qScore + 15,
              href: '/altar',
              ...(p.project ? { project: String(p.project) } : {}),
            })
          }
        }
      }
    } catch { /* optional */ }

    // 7. Hearth (household questions, concords, opened parcels, shared lists)
    try {
      const hearthHits = core.services.hearth?.search?.(query, effActor) ?? []
      if (Array.isArray(hearthHits)) {
        for (const hh of hearthHits) {
          const hScore = scoreTextMatch(query, terms, String(hh.title ?? ''), String(hh.subtitle ?? ''), String(hh.body ?? ''))
          if (hScore > 0) {
            results.push({
              kind: 'hearth',
              id: String(hh.id),
              title: String(hh.title),
              subtitle: String(hh.subtitle ?? 'hearth'),
              snippet: excerptAround(String(hh.body ?? ''), terms),
              score: hScore + 12,
              href: '/hearth',
            })
          }
        }
      }
    } catch { /* optional */ }

    results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    return { query, items: results.slice(0, cap) }
  }

  async function buildPulseDatasets(snap: PulseSnapshot) {
    const vitality = [
      {
        label: 'Needs You',
        value: snap.attentionCount,
        note: snap.petitions.length ? `${snap.petitions.length} open card(s)` : 'All sealed',
        tone: snap.attentionCount > 0 ? 'warn' : 'good',
      },
      {
        label: 'Errands',
        value: snap.errands.working,
        note: snap.errands.reviewReady ? `${snap.errands.reviewReady} awaiting seal` : `${snap.errands.queued} queued`,
        tone: snap.errands.blocked > 0 ? 'bad' : (snap.errands.reviewReady > 0 ? 'warn' : ''),
      },
      {
        label: 'Ready Rungs',
        value: snap.projects.reduce((acc, p) => acc + p.readyCount, 0),
        note: `${snap.projects.length} active ${snap.projects.length === 1 ? 'ladder' : 'ladders'}`,
      },
      {
        label: 'Watchtowers',
        value: `${snap.watchtowers.ok}/${snap.watchtowers.ok + snap.watchtowers.warn + snap.watchtowers.down}`,
        note: snap.watchtowers.down > 0 ? `${snap.watchtowers.down} down` : (snap.watchtowers.warn > 0 ? `${snap.watchtowers.warn} warn` : 'All steady'),
        tone: snap.watchtowers.down > 0 ? 'bad' : (snap.watchtowers.warn > 0 ? 'warn' : 'good'),
      },
      {
        label: 'Models today',
        value: snap.seraph.calls,
        unit: 'calls',
        note: snap.seraph.cloudUsd > 0 ? `$${snap.seraph.cloudUsd.toFixed(3)} cloud` : snap.seraph.provider,
      },
    ]

    const focus = snap.focus.length > 0
      ? snap.focus.map((f) => ({
          id: f.id,
          text: f.text,
          done: f.done,
          ...(f.project ? { note: f.project } : {}),
        }))
      : [{ text: 'No focus priorities kept for today yet — set one below or tell the Voice.', done: false, placeholder: true }]

    const decisions = [
      ...snap.petitions.map((p) => ({
        kind: 'Decision',
        item: p.question,
        scope: p.project ?? 'hub',
        state: p.undoable ? 'open' : 'gated',
      })),
      ...snap.errands.items.map((e) => ({
        kind: 'Errand',
        item: e.title,
        scope: e.project,
        state: e.state,
      })),
    ].slice(0, 12)

    const projects = snap.projects.map((p) => ({
      name: p.name,
      label: `${p.name} (${p.done}/${p.leaves})`,
      value: p.done,
      max: Math.max(1, p.leaves),
    }))

    const readyRungs = snap.projects
      .filter((p) => p.nextReady)
      .map((p) => ({
        project: p.name,
        rung: p.nextReady!.id,
        title: p.nextReady!.title,
        ready: p.readyCount,
      }))

    const reminders = [
      ...snap.reminders.map((r) => ({
        text: r.title,
        done: false,
        note: [r.category, r.due, r.project].filter(Boolean).join(' · '),
      })),
      ...snap.vigil.items.map((v) => ({
        text: `[${v.severity}] ${v.title}`,
        done: false,
        note: `${v.office}${v.project ? ` · ${v.project}` : ''}`,
      })),
    ].slice(0, 12)

    let allTowers: { id: string; label: string; status: string; value?: string; detail?: string }[] = []
    try {
      const rawTowers = await core.watch.all()
      allTowers = rawTowers.slice(0, 12).map((w) => ({
        id: w.id,
        label: w.label,
        status: w.status,
        value: w.value,
        detail: w.detail,
      }))
    } catch { /* optional */ }

    const recentScroll = core.scroll
      .query({ limit: 15 })
      .filter((e) => !e.type.startsWith('artifact.data'))
      .slice(0, 8)
      .map((e) => ({
        at: e.ts.slice(11, 16),
        title: e.type,
        text: e.summary,
      }))

    const dateLabel = new Date(snap.now).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })

    return {
      meta: {
        now: snap.now,
        today: snap.today,
        dateLabel,
        office: canonicalOfficeFor(snap.now),
        headline: snap.headline,
        attentionCount: snap.attentionCount,
      },
      vitality,
      focus,
      decisions: decisions.length > 0 ? decisions : [{ kind: 'Status', item: 'All sealed — nothing waits on the Altar.', scope: 'hub', state: 'ok' }],
      projects: projects.length > 0 ? projects : [{ name: '—', label: 'No active projects', value: 0, max: 1 }],
      ready_rungs: readyRungs.length > 0 ? readyRungs : [{ project: '—', rung: '—', title: 'No ready agent rungs', ready: 0 }],
      reminders: reminders.length > 0 ? reminders : [{ text: 'No due reminders or open Vigil findings.', done: true }],
      watchtowers: allTowers,
      activity: recentScroll,
    }
  }

  async function ensureOrSyncBrief(actor: Actor = SYSTEM, forceCreate = false): Promise<{ id: string; url: string; title: string; snapshot: PulseSnapshot } | null> {
    if (!core.tools.get('artifact.create')) {
      if (forceCreate) throw new ToolError('Epiphany module is not available to create Miracle Pulse.', 503)
      return null
    }
    const snap = await buildSnapshot()
    const saved = readState()
    let existingArt: any | undefined
    let existingId = saved.briefArtifactId
    if (existingId) {
      existingArt = core.services.epiphany?.list?.()?.find((a: any) => a.id === existingId && !a.archivedAt)
      if (!existingArt) existingId = undefined
    }
    if (!existingId && !forceCreate) return null

    const datasets = await buildPulseDatasets(snap)
    const ownerCanUpgradeQuery = isOwner(actor) && existingArt && !(existingArt.capabilities ?? []).includes('query')
    const needsShellUpgrade =
      !existingArt ||
      existingArt.theme !== PULSE_THEME ||
      existingArt.kind === 'composed' ||
      saved.styleRev !== PULSE_STYLE_REV ||
      ownerCanUpgradeQuery

    if (existingId && !needsShellUpgrade && core.tools.get('artifact.data')) {
      for (const [name, value] of Object.entries(datasets)) {
        await core.tools.call(
          'artifact.data',
          { id: existingId, name, value },
          { actor: SYSTEM },
        )
      }
      return {
        id: existingId,
        url: `/a/${existingId}/`,
        title: 'Miracle Pulse',
        snapshot: { ...snap, briefArtifactId: existingId },
      }
    }

    const html = renderPulseObservatoryHtml(datasets)
    const capabilities = isOwner(actor) || existingArt?.capabilities?.includes('query')
      ? ['store', 'query']
      : ['store']

    let id: string
    if (existingId && core.tools.get('artifact.update')) {
      const updActor: Actor = existingArt?.capabilities?.includes('query') && !isOwner(actor)
        ? { kind: 'you', id: core.sigil.primaryOwner(), role: 'owner' }
        : actor
      const updated = await core.tools.call(
        'artifact.update',
        {
          id: existingId,
          title: 'Miracle Pulse',
          html,
          theme: PULSE_THEME,
          summary: 'Self-feeding observatory tracking focus, decisions, ladders, errands, watchtowers, and the Scroll.',
          tags: ['pulse', 'observatory', 'living'],
          capabilities,
          pinned: true,
          note: 'Analavos observatory layout',
        },
        { actor: updActor },
      ) as any
      id = String(updated.id ?? existingId)
    } else {
      const created = await core.tools.call(
        'artifact.create',
        {
          title: 'Miracle Pulse',
          html,
          scope: 'global',
          theme: PULSE_THEME,
          summary: 'Self-feeding observatory tracking focus, decisions, ladders, errands, watchtowers, and the Scroll.',
          tags: ['pulse', 'observatory', 'living'],
          capabilities,
        },
        { actor },
      ) as any
      id = String(created.id)
      try {
        if (core.tools.get('artifact.update')) {
          await core.tools.call('artifact.update', { id, pinned: true }, { actor: SYSTEM })
        }
      } catch { /* optional */ }
    }

    if (core.tools.get('artifact.data')) {
      for (const [name, value] of Object.entries(datasets)) {
        await core.tools.call('artifact.data', { id, name, value }, { actor: SYSTEM })
      }
    }

    writeState({ briefArtifactId: id, styleRev: PULSE_STYLE_REV })

    return {
      id,
      url: `/a/${id}/`,
      title: 'Miracle Pulse',
      snapshot: { ...snap, briefArtifactId: id },
    }
  }

  // Self-feeding Scroll subscription: debounce live dataset sync whenever meaningful hub events happen!
  let syncTimer: ReturnType<typeof setTimeout> | null = null
  const offScroll = core.scroll.on('*', (ev: ScrollEvent) => {
    // A tool call is a Scroll line of its own, and the sync below makes one for every dataset it pushes:
    // listening to those lines made the sync wake itself every 1.2 s for as long as the hub ran. What a tool
    // changes is told by its own line (note.saved, errand.started…), so the call itself is never the news.
    if (
      ev.type === 'tool.called' ||
      ev.type.startsWith('artifact.data') ||
      ev.type === 'artifact.updated' ||
      ev.type === 'artifact.created'
    ) {
      return
    }
    const saved = readState()
    if (!saved.briefArtifactId) return
    if (syncTimer) clearTimeout(syncTimer)
    syncTimer = setTimeout(() => {
      syncTimer = null
      void ensureOrSyncBrief(SYSTEM, false).catch(() => { /* ignore background sync error */ })
    }, 1200)
    syncTimer.unref?.()
  })

  activePulseDispose = () => {
    offScroll()
    if (syncTimer) {
      clearTimeout(syncTimer)
      syncTimer = null
    }
  }

  // Service
  core.services.pulse = {
    snapshot: buildSnapshot,
    search: omnisearch,
    focus: readFocus,
    setFocus,
    brief: (actor?: Actor) => ensureOrSyncBrief(actor ?? SYSTEM, true),
  }

  // HTTP Routes
  core.app.get('/api/pulse', async (c) => c.json(await buildSnapshot(c.get('actor'))))
  core.app.get('/api/pulse/search', async (c) => {
    const q = c.req.query('q') ?? ''
    const limit = c.req.query('limit') ? Number(c.req.query('limit')) : 20
    return c.json(await omnisearch(q, limit, c.get('actor')))
  })
  core.app.post('/api/pulse/focus', async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const items = setFocus(body?.items ?? [], c.get('actor'))
    return c.json({ items })
  })
  core.app.post('/api/pulse/brief', async (c) => {
    const actor = c.get('actor')
    if (!isOwner(actor)) throw new ToolError('Only an owner may compose the hub observatory.', 403)
    const out = await ensureOrSyncBrief(actor, true)
    return c.json(out)
  })

  // Tools (all read-only or low-risk personal focus tools exposed to Voice, Seniors, and Hub MCP!)
  core.tools.register({
    name: 'pulse.status',
    description: 'Get a complete situational awareness snapshot across open decisions, today\'s focus priorities, active/review-ready/blocked errands, projects & ready rungs, due note reminders, Vigil findings, Watchtowers, and model spend.',
    plugin: 'pulse',
    palette: { title: 'Hub situational awareness', group: 'Pulse' },
    inputSchema: { type: 'object', properties: {} },
    handler: async (_input, ctx) => buildSnapshot(ctx.actor),
  })

  core.tools.register({
    name: 'pulse.search',
    description: 'Unified omnisearch across all notes (every kind and category), Scriptorium library docs & transcripts, Epiphany artifacts, projects, plan rungs, specs, errands, open decisions, and personal/project remembrance.',
    plugin: 'pulse',
    palette: { title: 'Omnisearch everything', group: 'Pulse' },
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Keywords or phrase to search across the entire hub' },
        limit: { type: 'number', description: 'Max items to return (default 20)' },
      },
    },
    handler: async (input, ctx) => omnisearch(String(input?.query ?? ''), Number(input?.limit) || 20, ctx.actor),
  })

  core.tools.register({
    name: 'pulse.focus',
    description: 'Read or update today\'s personal focus priorities checklist (persisted for today and streamed to Miracle Pulse). Omit items to read today\'s list.',
    plugin: 'pulse',
    palette: { title: "Set today's focus", group: 'Pulse' },
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'List of priorities: strings or { id?, text, done?, project? }',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                required: ['text'],
                properties: {
                  id: { type: 'string' },
                  text: { type: 'string' },
                  done: { type: 'boolean' },
                  project: { type: 'string' },
                },
              },
            ],
          },
        },
      },
    },
    handler: async (input, ctx) => {
      if (Array.isArray(input?.items)) {
        return { today: todayKey(core.now()), items: setFocus(input.items, ctx.actor) }
      }
      return { today: todayKey(core.now()), items: readFocus(ctx.actor) }
    },
  })

  core.tools.register({
    name: 'pulse.brief',
    description: 'Compose or refresh the pinned self-feeding "Miracle Pulse" living command-center artifact in Epiphany (auto-updated whenever hub state changes with zero model tokens).',
    plugin: 'pulse',
    gated: true,
    palette: { title: 'Open Miracle Pulse command center', group: 'Pulse' },
    inputSchema: { type: 'object', properties: {} },
    handler: async (_input, ctx) => ensureOrSyncBrief(ctx.actor, true),
  })
}
