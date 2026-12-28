#!/usr/bin/env node
// panda-os `design-system/lint/check-ui-glyphs.mjs` (ADR-005). Apps copy this file verbatim (wave B);
// change it here, never in an app repo.
//
// Zero-dependency (Node >= 18, built-ins only) checker that fails when UI files gain emoji or icon
// characters (governance invariant 4; ui-patterns-chung.md §10). Existing ones are tolerated via a
// per-file count baseline (a "ratchet"): counts may go down, never up.
//
// Scope comes from the app's `.ui-tokens.json` (`include` / `exclude`; `tokenFiles` is accepted but
// only `exclude` skips a file here). Baseline: `.ui-glyphs-baseline.json` = { "path": count }.
//
// Usage: node check-ui-glyphs.mjs [--root DIR] [--all] [--update-baseline [--allow-increase]]
// Exit:  0 ok · 1 glyphs above baseline, stale baseline (counts went down but the baseline was not
//        lowered in the same change) or refused baseline raise · 2 bad config / arguments / I/O error

import fs from 'node:fs';
import path from 'node:path';

const CONFIG_FILE = '.ui-tokens.json';
const BASELINE_FILE = '.ui-glyphs-baseline.json';
const CONFIG_KEYS = new Set(['include', 'exclude', 'tokenFiles']);
const ALWAYS_SKIPPED_DIRS = new Set(['node_modules', '.git']);

const CSS_EXT = new Set(['.css', '.scss']);
const HTML_EXT = new Set(['.html', '.vue', '.svelte']);
const JS_EXT = new Set(['.tsx', '.jsx', '.ts', '.js', '.mjs', '.cjs']);

// ---------------------------------------------------------------------------------------------
// The glyph set: ui-patterns-chung.md §10 grep, written as code points.
// U+2013 (en dash) and U+00B7 (middle dot) are NOT in it: the shared format functions use them.
// ---------------------------------------------------------------------------------------------

const GLYPH_RANGES = [
  [0x1f000, 0x1faff], // emoji and pictographs
  [0x2600, 0x27bf], // miscellaneous symbols, dingbats
  [0x2190, 0x21ff], // arrows
  [0x2300, 0x23ff], // miscellaneous technical
  [0x2b00, 0x2bff], // miscellaneous symbols and arrows
  [0x25a0, 0x25ff], // geometric shapes
  [0x2139, 0x2139], // information source
  [0x2022, 0x2022], // bullet
  [0x22ef, 0x22ef], // midline horizontal ellipsis
  [0xfe0f, 0xfe0f], // emoji variation selector
];
const VS16 = 0xfe0f;

const inSet = (cp) => GLYPH_RANGES.some(([a, b]) => cp >= a && cp <= b);
const hex = (cp) => cp.toString(16).toUpperCase().padStart(4, '0');

const LITERAL_RE = new RegExp(
  `[${GLYPH_RANGES.map(([a, b]) => (a === b ? `\\u{${a.toString(16)}}` : `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`)).join('')}]`,
  'gu',
);

// Named HTML entities whose code point is in the set (membership is re-checked by inSet).
const NAMED_ENTITIES = {
  larr: 0x2190, uarr: 0x2191, rarr: 0x2192, darr: 0x2193, harr: 0x2194, varr: 0x2195,
  nwarr: 0x2196, nearr: 0x2197, searr: 0x2198, swarr: 0x2199, nlarr: 0x219a, nrarr: 0x219b,
  nharr: 0x21ae, map: 0x21a6, larrhk: 0x21a9, rarrhk: 0x21aa, crarr: 0x21b5, lsh: 0x21b0,
  rsh: 0x21b1, olarr: 0x21ba, orarr: 0x21bb, lharu: 0x21bc, rharu: 0x21c0, rlarr: 0x21c4,
  lrarr: 0x21c6, lArr: 0x21d0, uArr: 0x21d1, rArr: 0x21d2, dArr: 0x21d3, hArr: 0x21d4,
  leftarrow: 0x2190, uparrow: 0x2191, rightarrow: 0x2192, downarrow: 0x2193, leftrightarrow: 0x2194,
  Leftarrow: 0x21d0, Rightarrow: 0x21d2, Leftrightarrow: 0x21d4,
  bull: 0x2022, bullet: 0x2022, ctdot: 0x22ef, hbar: 0x210f, incare: 0x2105,
  check: 0x2713, checkmark: 0x2713, cross: 0x2717, star: 0x2606, starf: 0x2605, bigstar: 0x2605,
  hearts: 0x2665, heartsuit: 0x2665, spades: 0x2660, spadesuit: 0x2660, clubs: 0x2663,
  clubsuit: 0x2663, diams: 0x2666, diamondsuit: 0x2666, phone: 0x260e, female: 0x2640,
  male: 0x2642, sung: 0x266a, flat: 0x266d, natural: 0x266e, sharp: 0x266f, malt: 0x2720,
  maltese: 0x2720, sext: 0x2736, loz: 0x25ca, lozenge: 0x25ca, squ: 0x25a1, square: 0x25a1,
  squf: 0x25aa, squarf: 0x25aa, blacksquare: 0x25aa, rect: 0x25ad, marker: 0x25ae,
  utri: 0x25b5, triangle: 0x25b5, utrif: 0x25b4, blacktriangle: 0x25b4, dtri: 0x25bf,
  triangledown: 0x25bf, dtrif: 0x25be, blacktriangledown: 0x25be, ltri: 0x25c3,
  triangleleft: 0x25c3, ltrif: 0x25c2, blacktriangleleft: 0x25c2, rtri: 0x25b9,
  triangleright: 0x25b9, rtrif: 0x25b8, blacktriangleright: 0x25b8, xutri: 0x25b3,
  bigtriangleup: 0x25b3, xdtri: 0x25bd, bigtriangledown: 0x25bd, cir: 0x25cb, bigcirc: 0x25ef,
  xcirc: 0x25ef, tridot: 0x25ec, target: 0x2316, telrec: 0x2315, lceil: 0x2308, rceil: 0x2309,
  lfloor: 0x230a, rfloor: 0x230b,
};

// Hint per glyph: the closed icon list is ui-patterns-chung.md §15 (`icon/*`); a glyph with no
// matching name there is NOT a licence to invent one: ask Panda to extend the list.
const HINT_ASK =
  'Dùng icon của bộ icon theo tên hành động (`icon/*`, ui-patterns-chung.md §15); chưa có tên hợp thì hỏi Panda thêm vào danh sách, không tự đặt.';
const HINTS = new Map();
const hint = (cps, text) => cps.forEach((cp) => HINTS.set(cp, text));
hint([0x2713, 0x2714, 0x2705, 0x2611, 0x2705], 'Dùng `icon/done` (xong/xác nhận) hoặc `icon/success` (trạng thái xong), không gõ ký tự.');
hint([0x2717, 0x2718, 0x2715, 0x2716, 0x274c, 0x274e], 'Dùng `icon/close` (đóng) hoặc `icon/error` (lỗi), không gõ ký tự.');
hint([0x2190, 0x2b05, 0x25c0, 0x25c2], 'Dùng `icon/back` (quay lại), không gõ ký tự.');
hint([0x2192, 0x27a1, 0x2b95, 0x25b6, 0x25b8, 0x25b9], 'Dùng `icon/forward` (vào chi tiết), không gõ ký tự.');
hint([0x2191, 0x2193, 0x25b2, 0x25bc, 0x25b3, 0x25bd, 0x25b4, 0x25be, 0x2b06, 0x2b07], 'Dùng `icon/expand` (mở/gập) hoặc icon sắp xếp của bộ icon, không gõ ký tự.');
hint([0x2139], 'Dùng `icon/info`, không gõ ký tự.');
hint([0x26a0], 'Dùng `icon/warning`, không gõ ký tự.');
hint([0x22ef], 'Dùng `icon/more` (thao tác khác), không gõ ký tự.');
hint([0x2022], 'Dấu đầu dòng dùng danh sách `<ul>`/`list-style`; dấu ngăn cách dùng CSS, không gõ ký tự.');
hint([VS16], 'Ký tự chọn kiểu emoji đứng một mình; xoá đi, không gõ ký tự trang trí.');

const hintFor = (cp) => HINTS.get(cp) ?? HINT_ASK;

// ---------------------------------------------------------------------------------------------
// Glob matching (`**`, `*`, `?`) anchored at the repo root, posix separators.
// ---------------------------------------------------------------------------------------------

function globToRegExp(glob) {
  const g = glob.replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

const anyMatch = (regexps, p) => regexps.some((r) => r.test(p));

// ---------------------------------------------------------------------------------------------
// Comment stripping. Every transform keeps offsets stable (blank out, never delete) so that line
// and column numbers computed on the transformed text are the real ones.
// ---------------------------------------------------------------------------------------------

// Blank comments in JS / CSS / SCSS source. Strings are skipped over (never blanked) so that `//`
// inside "http://x" or "//cdn/x" is not mistaken for a comment; a `//` right after `:` is not a comment
// either (URL in JSX text, `url(http://x)` in SCSS).
//   regex: skip regex literals (`/^https?:\/\//`), recognised by what precedes the `/` (an operator,
//          `(`, `,`, `return` ...): after an identifier, `)` or `]` the `/` is a division.
//   jsx:   track JSX (tags, attribute strings, `{}` containers) so `//` inside JSX text is text. If the
//          file does not balance as JSX (e.g. `<T extends X>(x) =>` generics), the result is discarded
//          and the plain stripping above is used instead.
const EXPR_PREV = new Set([...'(,=:[!&|?{;+-*%^~']);
const EXPR_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'yield', 'await', 'void', 'delete', 'throw', 'else', 'do']);
const IDENT_CHAR = /[A-Za-z0-9_$]/;

function stripCode(src, { line, regex = false, jsx = false }) {
  const result = stripCodePass(src, { line, regex, jsx });
  return result.balanced ? result.text : stripCodePass(src, { line, regex, jsx: false }).text;
}

function stripCodePass(src, { line, regex, jsx }) {
  const out = [];
  const n = src.length;
  const blank = (a, b) => {
    for (let k = a; k < b; k++) out.push(src[k] === '\n' || src[k] === '\r' ? src[k] : ' ');
  };
  // JSX frames: text (children), tag (inside `<...>`), expr (code inside `{...}`, counts nested braces).
  const stack = [];
  let lastSig = ''; // last significant (non-space, non-comment) code character
  let prevSig = '';
  let word = ''; // identifier being read / just read (for `return <div>`, `typeof /re/`)
  let inWord = false;
  const sig = (c) => {
    prevSig = lastSig;
    lastSig = c;
    if (IDENT_CHAR.test(c)) {
      word = inWord ? word + c : c;
      inWord = true;
    } else {
      word = '';
      inWord = false;
    }
  };
  const exprPosition = () =>
    lastSig === '' || EXPR_PREV.has(lastSig) || (prevSig === '=' && lastSig === '>') || (word !== '' && EXPR_KEYWORDS.has(word));

  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    const f = stack[stack.length - 1];

    if (f && f.k === 'text') {
      if (c === '{') {
        stack.push({ k: 'expr', braces: 0 });
        sig('{');
      } else if (c === '<' && d !== undefined && /[A-Za-z_>/]/.test(d)) {
        stack.push({ k: 'tag', closing: d === '/' });
      }
      out.push(c);
      i++;
      continue;
    }

    if (f && f.k === 'tag') {
      if (c === '"' || c === "'") {
        const e = src.indexOf(c, i + 1);
        const end = e < 0 ? n : e + 1;
        out.push(src.slice(i, end));
        i = end;
        continue;
      }
      if (c === '{') {
        stack.push({ k: 'expr', braces: 0 });
        sig('{');
      } else if (c === ',') {
        stack.pop(); // a comma never appears in a JSX tag: this was `<T,>` generics, not JSX
      } else if (c === '>') {
        stack.pop();
        if (f.closing) {
          if (stack[stack.length - 1]?.k === 'text') stack.pop(); // the children this tag closes
        } else if (src[i - 1] !== '/') {
          stack.push({ k: 'text' });
        }
        sig(')'); // an element is an expression: a following `/` is a division
      }
      out.push(c);
      i++;
      continue;
    }

    // Code (top level or inside a JSX `{...}` container).
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (line && c === '/' && d === '/' && src[i - 1] !== ':') {
      let end = src.indexOf('\n', i);
      if (end < 0) end = n;
      if (end > i && src[end - 1] === '\r') end--;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') j++;
        else if (c !== '`' && src[j] === '\n') break;
        j++;
      }
      j = Math.min(j + 1, n);
      out.push(src.slice(i, j));
      sig(c);
      i = j;
      continue;
    }
    if (regex && c === '/' && exprPosition()) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) {
          closed = true;
          break;
        }
        j++;
      }
      if (closed) {
        out.push(src.slice(i, j + 1));
        sig(')');
        i = j + 1;
        continue;
      }
    }
    if (jsx && c === '<' && d !== undefined && /[A-Za-z_>]/.test(d) && exprPosition()) {
      stack.push({ k: 'tag', closing: false });
      out.push(c);
      sig('<');
      i++;
      continue;
    }
    if (c === '{' && f) f.braces++;
    else if (c === '}' && f) {
      if (f.braces === 0) stack.pop(); // back to the text / tag that opened this container
      else f.braces--;
    }
    out.push(c);
    if (/\s/.test(c)) inWord = false;
    else sig(c);
    i++;
  }
  return { text: out.join(''), balanced: stack.length === 0 };
}

const REGION_RE = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi;

// html / vue / svelte: blank `<!-- -->`, then strip comments inside <script> (JS) and <style> (CSS).
// Prose outside those blocks is not quote-tracked: apostrophes in text would break it.
function stripHtml(src) {
  let t = src.replace(/<!--[\s\S]*?(?:-->|$)/g, (m) => m.replace(/[^\n\r]/g, ' '));
  t = t.replace(REGION_RE, (m, open, tag, body, close) => {
    const isScript = tag.toLowerCase() === 'script';
    const stripped = stripCode(body, { line: isScript, regex: isScript });
    return open + stripped + close;
  });
  return t;
}

// Offsets of <style> contents (the only place CSS escapes mean something in an html-like file).
function styleRanges(text) {
  const ranges = [];
  const re = new RegExp(REGION_RE.source, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[2].toLowerCase() === 'style') {
      const start = m.index + m[1].length;
      ranges.push([start, start + m[3].length]);
    }
  }
  return ranges;
}

function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1 };
  };
}

// ---------------------------------------------------------------------------------------------
// Glyph finders (run on comment-stripped text). Each hit: { pos, len, cp }.
// ---------------------------------------------------------------------------------------------

// True when the backslash at `idx` is itself escaped (odd run of backslashes before it).
function escapedBackslash(text, idx) {
  let n = 0;
  for (let k = idx - 1; k >= 0 && text[k] === '\\'; k--) n++;
  return n % 2 === 1;
}

function findLiterals(text) {
  const hits = [];
  LITERAL_RE.lastIndex = 0;
  let m;
  while ((m = LITERAL_RE.exec(text)) !== null) {
    hits.push({ pos: m.index, len: m[0].length, cp: m[0].codePointAt(0) });
  }
  return hits;
}

// Four-digit and braced JS escapes, plus surrogate pairs written as two four-digit escapes.
const JS_ESCAPE_RE = /\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})(?:\\u([dD][c-fC-F][0-9a-fA-F]{2}))?/g;
function findJsEscapes(text) {
  const hits = [];
  JS_ESCAPE_RE.lastIndex = 0;
  let m;
  while ((m = JS_ESCAPE_RE.exec(text)) !== null) {
    if (escapedBackslash(text, m.index)) continue;
    let cp;
    if (m[1] !== undefined) cp = parseInt(m[1], 16);
    else {
      const hi = parseInt(m[2], 16);
      const lo = m[3] === undefined ? NaN : parseInt(m[3], 16);
      cp = hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff ? 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00) : hi;
    }
    if (cp <= 0x10ffff && inSet(cp)) hits.push({ pos: m.index, len: m[0].length, cp });
  }
  return hits;
}

// `&#8594;` `&#x2192;` and named entities.
const ENTITY_RE = /&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?|&([A-Za-z][A-Za-z0-9]*);/g;
function findEntities(text) {
  const hits = [];
  ENTITY_RE.lastIndex = 0;
  let m;
  while ((m = ENTITY_RE.exec(text)) !== null) {
    let cp;
    if (m[3] !== undefined) cp = Object.hasOwn(NAMED_ENTITIES, m[3]) ? NAMED_ENTITIES[m[3]] : NaN;
    else cp = parseInt(m[1] ?? m[2], m[1] !== undefined ? 16 : 10);
    if (cp <= 0x10ffff && inSet(cp)) hits.push({ pos: m.index, len: m[0].length, cp });
  }
  return hits;
}

// CSS `\2192` / `\1F600 ` (1-6 hex digits, optional single trailing space), e.g. in `content:`.
const CSS_ESCAPE_RE = /\\([0-9a-fA-F]{1,6})/g;
function findCssEscapes(text, ranges) {
  const hits = [];
  CSS_ESCAPE_RE.lastIndex = 0;
  let m;
  while ((m = CSS_ESCAPE_RE.exec(text)) !== null) {
    if (ranges && !ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    if (escapedBackslash(text, m.index)) continue;
    const cp = parseInt(m[1], 16);
    if (cp <= 0x10ffff && inSet(cp)) hits.push({ pos: m.index, len: m[0].length, cp });
  }
  return hits;
}

function scanText(text, ext) {
  const isCss = CSS_EXT.has(ext);
  const isHtml = HTML_EXT.has(ext);
  const src = isCss
    ? stripCode(text, { line: ext === '.scss' })
    : isHtml
      ? stripHtml(text)
      : stripCode(text, { line: true, regex: true, jsx: ext !== '.ts' });
  const hits = findLiterals(src);
  if (isCss) {
    hits.push(...findCssEscapes(src, null));
  } else {
    hits.push(...findJsEscapes(src));
    hits.push(...findEntities(src));
    if (isHtml) hits.push(...findCssEscapes(src, styleRanges(src)));
  }
  hits.sort((a, b) => a.pos - b.pos);
  // A glyph + U+FE0F (emoji presentation) is one glyph, one hit.
  const merged = [];
  for (const h of hits) {
    const prev = merged[merged.length - 1];
    if (h.cp === VS16 && prev && prev.cp !== VS16 && prev.pos + prev.len === h.pos) {
      prev.len += h.len;
      continue;
    }
    merged.push(h);
  }
  const where = lineIndex(src);
  return merged.map((h) => ({ ...h, ...where(h.pos) }));
}

// ---------------------------------------------------------------------------------------------
// Repo walk, config, baseline.
// ---------------------------------------------------------------------------------------------

class ConfigError extends Error {}

function walk(root) {
  const files = [];
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!ALWAYS_SKIPPED_DIRS.has(entry.name)) visit(path.join(dir, entry.name), relPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  };
  visit(root, '');
  return files.sort();
}

function loadConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) throw new ConfigError(`Thiếu ${CONFIG_FILE} trong ${root}`);
  const text = fs.readFileSync(file, 'utf8'); // fs error => exit 2 via the top-level handler
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE} không phải JSON hợp lệ: ${e.message}`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${CONFIG_FILE} phải là một object`);
  }
  for (const key of Object.keys(raw)) {
    if (!CONFIG_KEYS.has(key)) throw new ConfigError(`${CONFIG_FILE}: khoá lạ "${key}" (chỉ có include, exclude, tokenFiles)`);
  }
  const list = (key, required) => {
    const v = raw[key];
    if (v === undefined) {
      if (required) throw new ConfigError(`${CONFIG_FILE}: thiếu "${key}"`);
      return [];
    }
    if (!Array.isArray(v) || v.some((s) => typeof s !== 'string' || s === '')) {
      throw new ConfigError(`${CONFIG_FILE}: "${key}" phải là mảng chuỗi glob`);
    }
    if (required && v.length === 0) throw new ConfigError(`${CONFIG_FILE}: "${key}" không được rỗng`);
    return v;
  };
  list('tokenFiles', false); // validated for shape, deliberately unused: token files are scanned for glyphs
  return { include: list('include', true).map(globToRegExp), exclude: list('exclude', false).map(globToRegExp) };
}

function loadBaseline(root) {
  const file = path.join(root, BASELINE_FILE);
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8'); // fs error => exit 2 via the top-level handler
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${BASELINE_FILE} không phải JSON hợp lệ: ${e.message}`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${BASELINE_FILE} sai dạng: cần { "đường/dẫn": số }`);
  }
  for (const n of Object.values(raw)) {
    if (!Number.isInteger(n) || n < 0) throw new ConfigError(`${BASELINE_FILE} sai dạng: cần { "đường/dẫn": số }`);
  }
  return raw;
}

function scanRepo(root, config) {
  const hits = [];
  for (const rel of walk(root)) {
    if (!anyMatch(config.include, rel)) continue;
    if (anyMatch(config.exclude, rel)) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!CSS_EXT.has(ext) && !HTML_EXT.has(ext) && !JS_EXT.has(ext)) continue;
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const h of scanText(text, ext)) hits.push({ file: rel, ...h });
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------
// Ratchet.
// ---------------------------------------------------------------------------------------------

// Max hits listed per over-baseline file that already has baselined hits (see main).
const SHOW_LIMIT = 10;

function countByFile(hits) {
  const counts = {};
  for (const h of hits) counts[h.file] = (counts[h.file] ?? 0) + 1;
  return counts;
}

// Files whose count is above the baseline entry (absent entry = 0).
function exceeded(counts, baseline) {
  const out = [];
  for (const file of Object.keys(counts).sort()) {
    const allowed = baseline[file] ?? 0;
    if (counts[file] > allowed) out.push({ file, count: counts[file], allowed });
  }
  return out;
}

function sortedBaseline(counts) {
  const out = {};
  for (const file of Object.keys(counts).sort()) out[file] = counts[file];
  return out;
}

// ---------------------------------------------------------------------------------------------
// CLI.
// ---------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { root: process.cwd(), update: false, allowIncrease: false, all: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') {
      const v = argv[++i];
      if (!v) throw new ConfigError('--root cần một thư mục');
      opts.root = path.resolve(v);
    } else if (a === '--update-baseline') opts.update = true;
    else if (a === '--allow-increase') opts.allowIncrease = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new ConfigError(`Tham số lạ: ${a}`);
  }
  if (opts.allowIncrease && !opts.update) throw new ConfigError('--allow-increase chỉ dùng cùng --update-baseline');
  return opts;
}

function describe(h) {
  const shown = h.cp === VS16 ? '' : ` (${String.fromCodePoint(h.cp)})`;
  return `${h.file}:${h.line}:${h.col} U+${hex(h.cp)}${shown}  -> ${hintFor(h.cp)}`;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log('node check-ui-glyphs.mjs [--root DIR] [--all] [--update-baseline [--allow-increase]]');
    return 0;
  }
  const config = loadConfig(opts.root);
  const baseline = loadBaseline(opts.root);
  const hits = scanRepo(opts.root, config);
  const counts = countByFile(hits);
  const over = exceeded(counts, baseline);

  if (opts.update) {
    if (over.length > 0 && !opts.allowIncrease) {
      console.error('Từ chối ghi baseline: có file sẽ TĂNG so với baseline hiện tại (thêm --allow-increase nếu thật sự cần):');
      for (const o of over) console.error(`  ${o.file}: ${o.allowed} -> ${o.count}`);
      return 1;
    }
    fs.writeFileSync(path.join(opts.root, BASELINE_FILE), `${JSON.stringify(sortedBaseline(counts), null, 2)}\n`);
    console.log(`Đã ghi ${BASELINE_FILE} (${Object.keys(counts).length} file).`);
    for (const o of over) console.log(`  TĂNG ${o.file}: ${o.allowed} -> ${o.count}`);
    return 0;
  }

  if (over.length > 0) {
    // A file with no baseline entry: every hit is new, list them all. One that already carries old
    // hits: the count cannot tell old from new, so list only the first SHOW_LIMIT and point at
    // `git diff` instead of burying the new line in the old ones.
    for (const o of over) {
      const fileHits = hits.filter((h) => h.file === o.file);
      const shown = opts.all || o.allowed === 0 ? fileHits : fileHits.slice(0, SHOW_LIMIT);
      for (const h of shown) console.log(describe(h));
      if (shown.length < fileHits.length) {
        console.log(
          `  … còn ${fileHits.length - shown.length} chỗ nữa trong ${o.file} (phần lớn là chỗ cũ đã ghi baseline).` +
            ` Tìm chỗ mới: git diff <nhánh gốc> -- ${o.file} · xem hết: thêm --all`,
        );
      }
    }
    console.log('');
    for (const o of over) console.log(`${o.file}: ${o.count} (baseline cho phép ${o.allowed})`);
    console.log(`\n${over.length} file vượt baseline. Dùng icon của bộ icon; KHÔNG nâng baseline để cho qua.`);
    return 1;
  }

  const lowered = [];
  for (const file of Object.keys(baseline)) {
    const now = counts[file] ?? 0;
    if (now < baseline[file]) lowered.push(`${file}: ${baseline[file]} -> ${now}`);
  }
  if (lowered.length > 0) {
    // Fail on purpose: a baseline left above the real count lets new glyphs back in unnoticed.
    for (const e of lowered) console.log(`  ${e}`);
    console.log(
      `\n${lowered.length} file đã GIẢM nhưng baseline chưa hạ. Chạy: node scripts/check-ui-glyphs.mjs --update-baseline` +
        ` rồi commit ${BASELINE_FILE} trong cùng PR (để baseline cũ thì chỗ vừa dọn bị gõ lại cũng không ai biết).`,
    );
    return 1;
  }
  console.log('OK.');
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(e.message);
    process.exitCode = 2;
  } else if (e && typeof e.code === 'string' && typeof e.syscall === 'string') {
    // fs error (EACCES, ENOENT on --root, EISDIR, ...): an environment problem, not a glyph violation.
    console.error(`Lỗi đọc/ghi file: ${e.message}`);
    process.exitCode = 2;
  } else {
    throw e;
  }
}
