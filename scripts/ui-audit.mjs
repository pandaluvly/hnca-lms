// panda-os `design-system/lint/browser/ui-audit.mjs` (ADR-006). Apps copy this file verbatim to
// `scripts/ui-audit.mjs` (wave C2); change it here, never in an app repo.
//
// Audits the CURRENT state of a Playwright `page` in a real browser: axe-core (WCAG 2.0-2.2 A/AA tags),
// text below 12px, interactive targets below the profile's size, and 4K layout (>= 2560px wide).
// Findings are ratcheted per screen against `.ui-audit-baseline.json` (counts may go down, never up),
// same idea as check-ui-tokens / check-ui-glyphs.
//
// Runtime: Node >= 18, ESM. No dependency of its own: the app supplies `@playwright/test` (the `page`)
// and `axe-core` as a DIRECT, pinned devDependency of `appRoot` (default cwd), or passes `axeSource`.
//
// Usage from an app's Playwright spec:
//   import { auditPage, expectWithinBaseline } from '../scripts/ui-audit.mjs';
//   const findings = await auditPage(page, { profile: 'touch' });
//   expectWithinBaseline(findings, { key: 'login@390', baselinePath: '.ui-audit-baseline.json' });
//
// Baseline: { "<screen>@<viewport>": { "<rule>": count } }, keys sorted.
// Env:  UI_AUDIT_UPDATE=1 rewrites the entry for `key` (refused if any count rises);
//       UI_AUDIT_ALLOW_INCREASE=1 additionally lets rising counts be written.
// Orphans: `expectWithinBaseline(..., { seenLog })` records each key; a global teardown calls
//       `assertNoOrphanKeys({ seenKeys: readSeenKeys(seenLog), baselinePath })` after a FULL run.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const PROFILES = new Set(['touch', 'pointer']);
const DENSITIES = new Set(['comfortable', 'compact']);
const WIDE_MIN_VIEWPORT = 2560;
const DEFAULT_MAX_CONTENT_WIDTH = 1600;
const MAX_LISTED = 20;

// ---------------------------------------------------------------------------------------------
// axe-core source
// ---------------------------------------------------------------------------------------------

// axe-core must be a direct dependency of the app root: a transitive copy (e.g. through
// eslint-plugin-jsx-a11y) changes version with an unrelated upgrade and would shift baselines.
function loadAxe(appRoot) {
  const root = path.resolve(appRoot ?? process.cwd());
  const req = createRequire(path.join(root, 'noop.js'));
  let file;
  for (const id of ['axe-core/axe.min.js', 'axe-core']) {
    try {
      file = req.resolve(id);
      break;
    } catch {
      // try the next candidate
    }
  }
  if (!file) {
    throw new Error(
      `Không tìm thấy gói axe-core từ "${root}". Thêm axe-core (đúng một phiên bản, không ^ ~) vào devDependencies của app, hoặc truyền options.axeSource / options.appRoot. ` +
        'Không có axe thì không được báo "0 vi phạm".',
    );
  }
  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    // handled below as "not direct"
  }
  const direct = ['dependencies', 'devDependencies', 'optionalDependencies'].some((k) => pkg[k] && 'axe-core' in pkg[k]);
  if (!direct) {
    throw new Error(
      `axe-core có trong node_modules của "${root}" nhưng không phải phụ thuộc TRỰC TIẾP trong package.json ở đó (thường là bản kéo theo của gói khác, ví dụ eslint-plugin-jsx-a11y). ` +
        'Thêm axe-core vào devDependencies với đúng một phiên bản (không ^ ~) để baseline không đổi khi gói khác nâng cấp; hoặc truyền options.axeSource.',
    );
  }
  return fs.readFileSync(file, 'utf8');
}

// ---------------------------------------------------------------------------------------------
// auditPage
// ---------------------------------------------------------------------------------------------

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ profile: 'touch'|'pointer', density?: 'comfortable'|'compact', content?: string, maxContentWidth?: number, axeSource?: string, appRoot?: string }} options
 * @returns {Promise<Array<{ rule: string, target: string, detail: string }>>} findings; `.axeVersion` (non-enumerable) names the axe-core used
 */
export async function auditPage(page, options = {}) {
  const { profile, density = 'comfortable', content = 'main', maxContentWidth = DEFAULT_MAX_CONTENT_WIDTH, axeSource, appRoot } = options;
  if (!PROFILES.has(profile)) {
    throw new Error(`options.profile phải là 'touch' hoặc 'pointer' (nhận: ${JSON.stringify(profile)}).`);
  }
  if (!DENSITIES.has(density)) {
    throw new Error(`options.density phải là 'comfortable' hoặc 'compact' (nhận: ${JSON.stringify(density)}).`);
  }
  if (density === 'compact' && profile !== 'pointer') {
    throw new Error("options.density 'compact' chỉ có nghĩa với profile 'pointer' (ui-patterns-chung.md §18.2); cảm ứng luôn ≥ 44.");
  }
  const source = axeSource ?? loadAxe(appRoot);

  const measured = await page.evaluate(measureInPage, { profile, density, content, maxContentWidth, wideMin: WIDE_MIN_VIEWPORT });
  const axe = await runAxe(page, source);

  const findings = [...axe.findings, ...measured];
  Object.defineProperty(findings, 'axeVersion', { value: axe.version, enumerable: false });
  return findings;
}

const axeTarget = (n) => n.target.map((t) => (Array.isArray(t) ? t.join(' ') : t)).join(' >> ');

// Runs axe in the top frame (iframes:false) and then in every other reachable frame on its own, so
// each node is counted once. The top frame must succeed (an axe failure is never "0 violations");
// a child frame that cannot be audited is reported as a finding, not skipped.
async function runAxe(page, source) {
  const findings = [];
  let version;
  const top = page.mainFrame();
  for (const frame of page.frames()) {
    const isTop = frame === top;
    const label = `frame(${frame.url() || 'about:blank'})`;
    try {
      if (!isTop) {
        if (frame.isDetached()) continue;
        const el = await frame.frameElement();
        if (el && !(await el.evaluate(isFrameShown))) continue;
      }
      const hasAxe = await frame.evaluate(() => typeof window.axe?.run === 'function');
      if (!hasAxe) await frame.addScriptTag({ content: source });
      const result = await frame.evaluate(runAxeInFrame, AXE_TAGS);
      if (!result || !Array.isArray(result.violations)) {
        throw new Error('axe.run trả về kết quả không đọc được (thiếu violations).');
      }
      if (isTop) version = result.version;
      for (const v of result.violations) {
        for (const n of v.nodes) {
          findings.push({
            rule: `axe:${v.id}`,
            target: isTop ? axeTarget(n) : `${label} >> ${axeTarget(n)}`,
            detail: `${v.help}${v.impact ? ` (${v.impact})` : ''}`,
          });
        }
      }
    } catch (e) {
      if (isTop) throw e;
      findings.push({
        rule: 'frame-not-audited',
        target: label,
        detail: `không kiểm được khung con này bằng axe (${String(e.message).split('\n')[0].slice(0, 120)})`,
      });
    }
  }
  return { findings, version };
}

function isFrameShown(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible';
}

async function runAxeInFrame(tags) {
  const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, iframes: false });
  return {
    version: window.axe.version,
    violations: (r?.violations ?? []).map((v) => ({
      id: v.id,
      help: v.help,
      impact: v.impact,
      nodes: v.nodes.map((n) => ({ target: n.target })),
    })),
  };
}

// Runs inside the page: must be self-contained (no closure over module scope).
function measureInPage({ profile, density, content, maxContentWidth, wideMin }) {
  const EPS = 0.1;
  const findings = [];

  const cssPath = (el) => {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      if (cur.id && document.querySelectorAll('#' + CSS.escape(cur.id)).length === 1) {
        parts.unshift('#' + CSS.escape(cur.id));
        break;
      }
      const tag = cur.localName;
      if (tag === 'html' || tag === 'body') {
        parts.unshift(tag);
        break;
      }
      let n = 1;
      for (let s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === tag) n++;
      parts.unshift(`${tag}:nth-of-type(${n})`);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };

  const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  const hasBox = (rects) => Array.from(rects).some((r) => r.width > 0 && r.height > 0);
  const union = (boxes) => ({
    l: Math.min(...boxes.map((b) => b.l)),
    t: Math.min(...boxes.map((b) => b.t)),
    r: Math.max(...boxes.map((b) => b.r)),
    b: Math.max(...boxes.map((b) => b.b)),
  });

  // Visible = not visibility:hidden and no ancestor (or itself) with opacity 0.
  const styleVisible = (el) => {
    if (getComputedStyle(el).visibility !== 'visible') return false;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (parseFloat(getComputedStyle(cur).opacity) === 0) return false;
    }
    return true;
  };

  // The part of `b` (a box belonging to `el`) that can still be seen: clipped by ancestors with
  // overflow hidden/clip (only the ones that actually clip it: `display:inline` boxes never clip, inline-block/flex/grid do; an absolutely positioned box escapes
  // ancestors up to its containing block; a fixed one escapes all of them and is clipped by the viewport;
  // `selfClips` is for text, which the element's own overflow clips),
  // and cut to the area reachable by scrolling (content pushed to negative coordinates is unreachable).
  const clipped = (el, b, selfClips = false) => {
    const out = { ...b };
    const cut = (o) => {
      out.l = Math.max(out.l, o.l);
      out.t = Math.max(out.t, o.t);
      out.r = Math.min(out.r, o.r);
      out.b = Math.min(out.b, o.b);
    };
    cut({ l: -window.scrollX, t: -window.scrollY, r: Infinity, b: Infinity });
    // overflow-x hidden/clip on html or body (it propagates to the viewport) makes everything past the right edge unreachable.
    const rootClipsX = [document.documentElement, document.body].some((e) => ['hidden', 'clip'].includes(getComputedStyle(e).overflowX));
    if (rootClipsX) cut({ l: -Infinity, t: -Infinity, r: document.documentElement.clientWidth, b: Infinity });
    let needPositioned = false;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const cs = getComputedStyle(cur);
      if ((cur !== el || selfClips) && cur !== document.body && cur !== document.documentElement && cs.display !== 'contents' && cs.display !== 'inline') {
        const positioned = cs.position !== 'static' || cs.transform !== 'none';
        if (!needPositioned || positioned) {
          const ox = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
          const oy = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
          if (ox || oy) {
            const r = cur.getBoundingClientRect();
            const pad = { l: r.left + cur.clientLeft, t: r.top + cur.clientTop };
            cut({
              l: ox ? pad.l : -Infinity,
              r: ox ? pad.l + cur.clientWidth : Infinity,
              t: oy ? pad.t : -Infinity,
              b: oy ? pad.t + cur.clientHeight : Infinity,
            });
          }
          if (positioned) needPositioned = false;
        }
      }
      if (cs.position === 'fixed') {
        cut({ l: 0, t: 0, r: window.innerWidth, b: window.innerHeight });
        break;
      }
      if (cs.position === 'absolute') needPositioned = true;
    }
    return out;
  };
  const seen = (c) => c.r - c.l > 1 && c.b - c.t > 1;

  // Box of an element that is actually there to be hit: painted, not hidden, not clipped away.
  // Returns the element's FULL border box (a half-clipped carousel item still has its full size), or null.
  const targetBox = (el) => {
    if (!hasBox(el.getClientRects()) || !styleVisible(el)) return null;
    const r = box(el.getBoundingClientRect());
    return seen(clipped(el, r)) ? r : null;
  };

  const snippet = (s) => {
    const t = s.replace(/\s+/g, ' ').trim();
    return t.length > 30 ? `${t.slice(0, 30)}…` : t;
  };

  // Text with a real, unclipped box. `skipAriaHidden` is for the icon-only decision of a target (decorative text does
  // not make a control a "text control"); the 12px floor counts aria-hidden text too, since it is still seen.
  const textVisible = (node, skipAriaHidden = false) => {
    const parent = node.parentElement;
    if (!parent || !(node.nodeValue ?? '').trim()) return false;
    if ((skipAriaHidden && parent.closest('[aria-hidden="true"]')) || !styleVisible(parent)) return false;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (!hasBox(range.getClientRects())) return false;
    return seen(clipped(parent, box(range.getBoundingClientRect()), true));
  };
  const SKIP_TEXT = new Set(['script', 'style', 'noscript', 'template', 'title']);
  const hasVisibleText = (root) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement && SKIP_TEXT.has(n.parentElement.localName)) continue;
      if (textVisible(n, true)) return true;
    }
    return false;
  };

  // --- text-size: one finding per element that directly holds visible text below the floor ---
  {
    const done = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || SKIP_TEXT.has(parent.localName) || done.has(parent)) continue;
      if (!textVisible(node)) continue;
      const size = parseFloat(getComputedStyle(parent).fontSize);
      const isAxis = !!parent.closest('[data-ui-audit="chart-axis"]');
      const floor = isAxis ? 11 : 12;
      if (size < floor - EPS) {
        done.add(parent);
        findings.push({
          rule: 'text-size',
          target: cssPath(parent),
          detail: `chữ "${snippet(node.nodeValue)}" cỡ ${+size.toFixed(2)}px, tối thiểu ${floor}px${isAxis ? ' (nhãn trục biểu đồ)' : ''}`,
        });
      }
    }
  }

  // --- target-size ---
  {
    const SELECTOR = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'select',
      'textarea',
      'summary',
      '[role="button"]',
      '[role="link"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="option"]',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const ICON_INPUT_TYPES = new Set(['checkbox', 'radio', 'image']);

    const blockish = (e) => {
      const d = getComputedStyle(e).display;
      return !d.startsWith('inline') && d !== 'contents';
    };
    const nearestBlock = (e) => {
      let cur = e;
      while (cur && !blockish(cur)) cur = cur.parentElement;
      return cur;
    };
    // Prose = a text node of at least two words, or one that ends in punctuation; a lone badge/label word is not.
    const isProse = (s) => {
      const t = s.trim();
      return t.split(/\s+/).length >= 2 || /[.,;:!?…)\]”»]$/.test(t);
    };
    // WCAG 2.5.8 inline exception: a link that flows inline inside a sentence of its block.
    const inlineLink = (a) => {
      if (a.localName !== 'a' || getComputedStyle(a).display !== 'inline') return false;
      const block = nearestBlock(a.parentElement);
      if (!block) return false;
      const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!(n.nodeValue ?? '').trim() || a.contains(n) || SKIP_TEXT.has(n.parentElement.localName)) continue;
        if (nearestBlock(n.parentElement) === block && isProse(n.nodeValue)) return true;
      }
      return false;
    };

    const num = (v) => parseFloat(v);
    // Absolutely positioned ::before/::after boxes inside a positioned element (used values from getComputedStyle).
    const pseudoBoxes = (el, own) => {
      const out = [];
      const ecs = getComputedStyle(el);
      if (ecs.position === 'static') return out;
      const padL = own.l + el.clientLeft;
      const padT = own.t + el.clientTop;
      for (const which of ['::before', '::after']) {
        const cs = getComputedStyle(el, which);
        if (cs.content === 'none' || cs.content === 'normal' || cs.display === 'none' || cs.position !== 'absolute' || cs.pointerEvents === 'none') continue;
        const content = cs.boxSizing === 'content-box';
        const w = num(cs.width) + (content ? num(cs.paddingLeft) + num(cs.paddingRight) + num(cs.borderLeftWidth) + num(cs.borderRightWidth) : 0);
        const h = num(cs.height) + (content ? num(cs.paddingTop) + num(cs.paddingBottom) + num(cs.borderTopWidth) + num(cs.borderBottomWidth) : 0);
        let left = num(cs.left);
        let top = num(cs.top);
        if (Number.isNaN(left) && !Number.isNaN(num(cs.right))) left = el.clientWidth - num(cs.right) - w;
        if (Number.isNaN(top) && !Number.isNaN(num(cs.bottom))) top = el.clientHeight - num(cs.bottom) - h;
        if ([w, h, left, top].some(Number.isNaN) || w <= 0 || h <= 0) continue;
        out.push({ l: padL + left, t: padT + top, r: padL + left + w, b: padT + top + h });
      }
      return out;
    };

    const thresholds = () => {
      if (profile === 'touch') return { text: { w: 0, h: 44 }, icon: { w: 44, h: 44 }, touch: true };
      return density === 'compact'
        ? { text: { w: 0, h: 28 }, icon: { w: 24, h: 24 } }
        : { text: { w: 0, h: 32 }, icon: { w: 28, h: 28 } };
    };
    const T = thresholds();

    for (const el of document.querySelectorAll(SELECTOR)) {
      if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.closest('[inert]') || getComputedStyle(el).pointerEvents === 'none') continue;
      if (el.getAttribute('tabindex') === '-1' && el.closest('[aria-hidden="true"]')) continue;
      if (inlineLink(el)) continue;

      let unmarked = '';
      if (el.getAttribute('data-ui-audit') === 'exempt-target') {
        if ((el.getAttribute('data-ui-audit-reason') ?? '').trim() !== '') continue;
        unmarked = ' (có data-ui-audit="exempt-target" nhưng thiếu data-ui-audit-reason nên vẫn tính)';
      }

      const type = el.localName === 'input' ? (el.getAttribute('type') ?? '').toLowerCase() : '';
      const own = targetBox(el);
      // A wrapping label always belongs to the control; a for= label only when it touches it or is within 8px
      // (size/touch-gap), so a label far away does not inflate the target. A control with no box is hit through any label.
      const near = (a, b) => Math.max(0, b.l - a.r, a.l - b.r) <= 8 + EPS && Math.max(0, b.t - a.b, a.t - b.b) <= 8 + EPS;
      const labels = (el.labels ? Array.from(el.labels).filter((l) => targetBox(l)) : []).filter(
        (l) => !own || l.contains(el) || near(own, box(l.getBoundingClientRect())),
      );
      const labelBoxes = labels.map((l) => box(l.getBoundingClientRect()));
      const withLabel = el.localName === 'input' && (type === 'checkbox' || type === 'radio');

      // A visually hidden control is hit through its label; a checkbox/radio is hit through its label too.
      let hit;
      const notes = [];
      if (!own) {
        if (labelBoxes.length === 0) continue;
        hit = union(labelBoxes);
        notes.push('đo theo nhãn');
      } else if (withLabel && labelBoxes.length > 0) {
        hit = union([own, ...labelBoxes]);
        notes.push('gộp với nhãn');
      } else {
        hit = own;
      }
      if (own) {
        const extra = pseudoBoxes(el, own);
        if (extra.length > 0) {
          hit = union([hit, ...extra]);
          notes.push('gộp vùng ::before/::after');
        }
      }

      const w = +(hit.r - hit.l).toFixed(1);
      const h = +(hit.b - hit.t).toFixed(1);

      let need;
      let why;
      if (T.touch) {
        need = T.icon;
        why = 'cảm ứng';
      } else {
        const textInput = el.localName === 'input' && !ICON_INPUT_TYPES.has(type);
        const isTextControl =
          el.localName === 'select' ||
          el.localName === 'textarea' ||
          textInput ||
          hasVisibleText(el) ||
          (withLabel && labels.some((l) => hasVisibleText(l)));
        need = isTextControl ? T.text : T.icon;
        why = `chuột${density === 'compact' ? ' gọn' : ''}, ${isTextControl ? 'control có chữ' : 'chỉ có icon'}`;
      }
      if (w < need.w - EPS || h < need.h - EPS) {
        findings.push({
          rule: 'target-size',
          target: cssPath(el),
          detail: `vùng bấm ${w}×${h}px${notes.length ? ` (${notes.join(', ')})` : ''}, cần ≥ ${need.w ? `${need.w}×` : 'cao '}${need.h}px (${why})${unmarked}`,
        });
      }
    }
  }

  // --- wide checks: only at viewport >= wideMin ---
  if (window.innerWidth >= wideMin) {
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) {
      findings.push({
        rule: 'wide-overflow',
        target: 'html',
        detail: `trang tràn ngang: rộng ${doc.scrollWidth}px trong khung ${doc.clientWidth}px`,
      });
    }
    const main = document.querySelector(content);
    if (!main) {
      findings.push({
        rule: 'wide-max-width',
        target: content,
        detail: `không thấy khung nội dung \`${content}\` nên không kiểm được giới hạn bề rộng (cần ≤ ${maxContentWidth}px)`,
      });
    } else {
      const width = +main.getBoundingClientRect().width.toFixed(1);
      if (width > maxContentWidth + EPS) {
        findings.push({
          rule: 'wide-max-width',
          target: cssPath(main),
          detail: `khung nội dung rộng ${width}px, tối đa ${maxContentWidth}px`,
        });
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------------------------
// Baseline ratchet
// ---------------------------------------------------------------------------------------------

export function summarize(findings) {
  const counts = {};
  for (const f of findings) counts[f.rule] = (counts[f.rule] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function readBaseline(file) {
  if (!fs.existsSync(file)) return {};
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Baseline ${file} không đọc được: ${e.message}`);
  }
  const bad = () => new Error(`Baseline ${file} sai dạng: cần { "<màn>@<viewport>": { "<rule>": số } }.`);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw bad();
  for (const rules of Object.values(data)) {
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw bad();
    for (const n of Object.values(rules)) if (!Number.isInteger(n) || n < 0) throw bad();
  }
  return data;
}

function writeBaseline(file, data) {
  const sortedKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const out = {};
  for (const [key, rules] of Object.entries(sortedKeys(data))) out[key] = sortedKeys(rules);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
}

function listFindings(findings, rule) {
  const hits = findings.filter((f) => f.rule === rule);
  const lines = hits.slice(0, MAX_LISTED).map((f) => `      ${f.target}  ${f.detail}`);
  if (hits.length > MAX_LISTED) lines.push(`      … còn ${hits.length - MAX_LISTED} chỗ`);
  return lines;
}

/**
 * Compares the findings of one screen with its baseline entry.
 * Throws (readable Vietnamese report) on: a count above baseline, a key not in baseline that has findings,
 * or a count below baseline (stale). With UI_AUDIT_UPDATE=1 rewrites the entry instead.
 */
export function expectWithinBaseline(findings, { key, baselinePath, seenLog }) {
  if (!key || !baselinePath) throw new Error('expectWithinBaseline cần { key, baselinePath }.');
  if (seenLog) {
    fs.mkdirSync(path.dirname(path.resolve(seenLog)), { recursive: true });
    fs.appendFileSync(seenLog, `${key}\n`);
  }
  const file = path.resolve(baselinePath);
  const counts = summarize(findings);
  const baseline = readBaseline(file);
  const isNew = !(key in baseline);
  const base = baseline[key] ?? {};

  const rising = Object.keys(counts).filter((r) => counts[r] > (base[r] ?? 0));
  const stale = Object.keys(base).filter((r) => (counts[r] ?? 0) < base[r]);

  if (process.env.UI_AUDIT_UPDATE === '1') {
    if (rising.length > 0 && process.env.UI_AUDIT_ALLOW_INCREASE !== '1') {
      throw new Error(
        [
          `UI_AUDIT_UPDATE=1 bị từ chối cho "${key}": số lượng sẽ TĂNG ở ${rising.map((r) => `\`${r}\``).join(', ')}.`,
          'Sửa vi phạm mới; nếu thật sự không tránh được, chạy lại với UI_AUDIT_ALLOW_INCREASE=1 và giải thích trong PR.',
          ...rising.flatMap((r) => [`  rule \`${r}\`: ${counts[r]} (baseline ${base[r] ?? 0})`, ...listFindings(findings, r)]),
        ].join('\n'),
      );
    }
    const next = { ...baseline };
    if (Object.keys(counts).length === 0) delete next[key];
    else next[key] = counts;
    writeBaseline(file, next);
    return { ok: true, updated: true, counts };
  }

  if (rising.length === 0 && stale.length === 0) return { ok: true, updated: false, counts };

  const lines = [`Kiểm giao diện trình duyệt: "${key}" lệch baseline (${path.basename(file)}).`];
  if (findings.axeVersion) lines.push(`Kiểm bằng axe-core ${findings.axeVersion} (đổi phiên bản axe có thể đổi số đếm).`);
  if (rising.length > 0) {
    lines.push(isNew ? `Khoá "${key}" chưa có trong baseline mà có vi phạm:` : 'Vi phạm vượt baseline:');
    for (const r of rising) {
      lines.push(`  rule \`${r}\`: ${counts[r]} > baseline ${base[r] ?? 0}`, ...listFindings(findings, r));
    }
    lines.push('Sửa chỗ vi phạm. Không nâng baseline cho qua (UI_AUDIT_UPDATE=1 UI_AUDIT_ALLOW_INCREASE=1 chỉ khi không tránh được, kèm giải thích trong PR).');
  }
  if (stale.length > 0) {
    lines.push('Baseline cũ (số vi phạm đã giảm mà baseline chưa hạ):');
    for (const r of stale) lines.push(`  rule \`${r}\`: còn ${counts[r] ?? 0}, baseline ghi ${base[r]}`);
    lines.push('Chạy lại với UI_AUDIT_UPDATE=1 rồi commit .ui-audit-baseline.json cùng PR.');
  }
  throw new Error(lines.join('\n'));
}

/** Keys recorded by `expectWithinBaseline(..., { seenLog })`, unique; a missing log means none were seen. */
export function readSeenKeys(seenLog) {
  if (!fs.existsSync(seenLog)) return [];
  return [...new Set(fs.readFileSync(seenLog, 'utf8').split('\n').filter(Boolean))];
}

/**
 * Fails when the baseline holds keys that the run never visited (spec renamed, removed or skipped), so a dead
 * entry cannot sit in the baseline as slack. Call it from a global teardown after a FULL run only; a filtered
 * run (--grep, one file) has not seen every key. With UI_AUDIT_UPDATE=1 the orphans are removed instead.
 */
export function assertNoOrphanKeys({ seenKeys, baselinePath }) {
  if (!Array.isArray(seenKeys) || !baselinePath) throw new Error('assertNoOrphanKeys cần { seenKeys: string[], baselinePath }.');
  const file = path.resolve(baselinePath);
  const baseline = readBaseline(file);
  const seen = new Set(seenKeys);
  const orphans = Object.keys(baseline).filter((k) => !seen.has(k));
  if (orphans.length === 0) return { ok: true, orphans: [] };
  if (process.env.UI_AUDIT_UPDATE === '1') {
    const next = { ...baseline };
    for (const k of orphans) delete next[k];
    writeBaseline(file, next);
    return { ok: true, orphans, pruned: true };
  }
  throw new Error(
    [
      `Baseline ${path.basename(file)} còn khoá mà lần chạy này không ghé qua (spec đã đổi tên, xoá hoặc bị bỏ qua):`,
      ...orphans.map((k) => `  ${k}`),
      'Khôi phục spec, hoặc chạy trọn bộ với UI_AUDIT_UPDATE=1 để xoá khoá mồ côi rồi commit baseline cùng PR.',
      'Chỉ kiểm sau một lần chạy TRỌN BỘ spec: chạy lọc (--grep, một file) thì khoá khác chưa được ghé qua là chuyện thường.',
    ].join('\n'),
  );
}
