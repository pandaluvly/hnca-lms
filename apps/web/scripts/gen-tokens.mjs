#!/usr/bin/env node
/**
 * Sinh CSS + hằng TS từ token thư viện Panda DS đã chép ở `apps/web/design-tokens/` (xem `NGUON.md`).
 *
 * Chạy (từ `apps/web`):
 *   node scripts/gen-tokens.mjs           ghi `app/tokens.generated.css` và `lib/tokens.generated.ts`
 *   node scripts/gen-tokens.mjs --check   sinh vào bộ nhớ, so với file trên đĩa; khác thì in tên file và thoát 1
 *
 * Brand = `hnca`. Màu Sáng vào `@theme static`; màu Tối vào khối `[data-theme="dark"]` (hnca chưa bật dark mode,
 * chưa phần tử nào đặt `data-theme`). Không thêm dependency.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GOC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NGUON = join(GOC, "design-tokens");
const FILE_CSS = join(GOC, "app", "tokens.generated.css");
const FILE_TS = join(GOC, "lib", "tokens.generated.ts");

const DONG_DAU = "SINH TỰ ĐỘNG từ apps/web/design-tokens bởi scripts/gen-tokens.mjs — không sửa tay.";

/** Dự phòng sau tên họ chữ thật (tên họ chữ lấy từ `brand/hnca`). */
const DU_PHONG_CHU = {
  body: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  heading: "Arial, sans-serif",
  mono: "ui-monospace, monospace",
};

const doc = (tuongDoi) => JSON.parse(readFileSync(join(NGUON, tuongDoi), "utf8"));

// ---------------------------------------------------------------------------
// Gộp cây token thành bảng phẳng `đường.dẫn` → nút token; giải alias `{…}`.
// ---------------------------------------------------------------------------
function lam_phang(goc, bang = new Map(), duong = []) {
  for (const [k, v] of Object.entries(goc)) {
    if (k.startsWith("$")) continue;
    if (v && typeof v === "object" && "$value" in v) bang.set([...duong, k].join("."), v);
    else if (v && typeof v === "object") lam_phang(v, bang, [...duong, k]);
  }
  return bang;
}

const bang = new Map();
for (const f of [
  "primitive.tokens.json",
  "brand/hnca.tokens.json",
  "color/light.tokens.json",
  "number.tokens.json",
  "typography.tokens.json",
  "effect.tokens.json",
  "motion/default.tokens.json",
]) {
  for (const [k, v] of lam_phang(doc(f))) {
    // `blur.*` có ở cả `number` và `effect` với cùng giá trị — trùng tên chỉ được phép khi giá trị y hệt.
    if (bang.has(k) && JSON.stringify(bang.get(k).$value) !== JSON.stringify(v.$value))
      throw new Error(`Token trùng tên giữa các file, khác giá trị: ${k}`);
    bang.set(k, v);
  }
}
const giam = new Map();
for (const [k, v] of lam_phang(doc("motion/reduced.tokens.json"))) giam.set(k, v);
const toi = lam_phang(doc("color/dark.tokens.json"));

const ALIAS = /^\{([^}]+)\}$/;
function giai(gt, nguon = bang, vet = []) {
  if (typeof gt !== "string") return gt;
  const m = ALIAS.exec(gt);
  if (!m) return gt;
  const nut = nguon.get(m[1]);
  if (!nut) throw new Error(`Alias không giải được: ${gt}`);
  if (vet.includes(m[1])) throw new Error(`Alias vòng: ${[...vet, m[1]].join(" → ")}`);
  return giai(nut.$value, nguon, [...vet, m[1]]);
}

// ---------------------------------------------------------------------------
// Định dạng giá trị.
// ---------------------------------------------------------------------------
const so = (n) => String(Number(n.toFixed(4)));
const px = (d) => `${so(d.value)}${d.unit}`;

function mau(gt, nguon = bang) {
  const g = giai(gt, nguon);
  const hex = g.hex.replace("#", "");
  const alpha = g.alpha ?? 1;
  if (alpha === 1) return g.hex.toLowerCase();
  const kenh = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${kenh.join(" ")} / ${so(alpha)})`;
}

const cubic = (a) => `cubic-bezier(${a.map(so).join(", ")})`;

function bongDo(gt) {
  return gt
    .map((l) => `${px(l.offsetX)} ${px(l.offsetY)} ${px(l.blur)} ${px(l.spread)} ${mau(l.color)}`)
    .join(", ");
}

const ten = (duong) => duong.replace(/\./g, "-");

// ---------------------------------------------------------------------------
// Sinh nội dung.
// ---------------------------------------------------------------------------
function sinh() {
  const theme = [];
  const goc = [];

  // 1. @theme static — màu (Tailwind sinh utility) + mốc màn ≥ 1440.
  for (const [k, v] of bang) {
    if (k.startsWith("color.")) theme.push(`  --${ten(k)}: ${mau(v.$value)};`);
  }
  for (const b of ["desktop", "wide", "qhd", "4k"]) {
    theme.push(`  --breakpoint-${b}: ${px(giai(bang.get(`bp.${b}`).$value))};`);
  }

  // 2. :root — phần Tailwind không cần biết.
  const nhom = (tienTo, tenCss, boQua = () => false) => {
    for (const [k, v] of bang) {
      if (!k.startsWith(`${tienTo}.`) || boQua(k)) continue;
      const g = giai(v.$value);
      const gt = typeof g === "object" ? px(g) : so(g);
      goc.push(`  --${tenCss}${k.slice(tienTo.length + 1)}: ${gt};`);
    }
  };
  nhom("space", "space-");
  nhom("size", "size-", (k) => k.startsWith("size.control-"));
  nhom("border-width", "border-width-");
  nhom("opacity", "opacity-");
  nhom("z", "z-");
  nhom("bp", "bp-");
  nhom("blur", "blur-");

  for (const [k, v] of bang) {
    if (k.startsWith("elevation.")) goc.push(`  --elevation-${k.slice(10)}: ${bongDo(v.$value)};`);
  }

  const dongMotion = (nguon) => {
    const ra = [];
    for (const [k, v] of nguon) {
      if (k.startsWith("motion.duration-")) ra.push(`  --${ten(k)}: ${px(v.$value)};`);
      else if (k.startsWith("motion.easing-")) ra.push(`  --${ten(k)}: ${cubic(v.$value)};`);
    }
    return ra;
  };
  goc.push(...dongMotion(bang));

  for (const vai of ["body", "heading", "mono"]) {
    const nut = bang.get(`font.family-${vai}`);
    goc.push(`  --font-family-${vai}: "${giai(nut.$value)}", ${DU_PHONG_CHU[vai]};`);
  }

  for (const [k, v] of bang) {
    if (!k.startsWith("text.")) continue;
    const t = v.$value;
    const vai = /^\{font\.family-(body|heading|mono)\}$/.exec(t.fontFamily)?.[1];
    if (!vai) throw new Error(`Họ chữ không phải alias font.family-*: ${k}`);
    const lh = v.$extensions?.["com.figma"]?.lineHeightPx;
    if (lh == null) throw new Error(`Thiếu lineHeightPx: ${k}`);
    const p = `--text-${k.slice(5)}`;
    goc.push(
      `  ${p}-font-family: var(--font-family-${vai});`,
      `  ${p}-font-size: ${px(t.fontSize)};`,
      `  ${p}-line-height: ${so(lh)}px;`,
      `  ${p}-font-weight: ${giai(t.fontWeight)};`,
      `  ${p}-letter-spacing: ${px(t.letterSpacing)};`,
    );
  }

  // 3. Khối tối: cùng tên biến `--color-*` với khối sáng, giải alias theo brand `hnca`. Alias `{color.*}` phải tra
  //    bảng TỐI trước (bảng gộp, màu tối thắng màu sáng cùng tên), nếu không `chart/1`… sẽ lấy giá trị sáng.
  const bangToi = new Map([...bang, ...toi]);
  const khoiToi = [];
  for (const [k, v] of toi) {
    if (!bang.has(k)) throw new Error(`Màu tối không có bản sáng cùng tên: ${k}`);
    khoiToi.push(`  --${ten(k)}: ${mau(v.$value, bangToi)};`);
  }
  for (const k of bang.keys()) {
    if (k.startsWith("color.") && !toi.has(k)) throw new Error(`Màu sáng thiếu bản tối: ${k}`);
  }

  const css = [
    `/* ${DONG_DAU} */`,
    "@theme static {",
    ...theme,
    "}",
    "",
    ":root {",
    ...goc,
    "}",
    "",
    '[data-theme="dark"] {',
    ...khoiToi,
    "}",
    "",
    "@media (prefers-reduced-motion: reduce) {",
    "  :root {",
    ...dongMotion(giam).map((d) => `  ${d}`),
    "  }",
    "}",
    "",
  ].join("\n");

  const ms = (k) => {
    const d = bang.get(k).$value;
    if (d.unit !== "ms") throw new Error(`${k} không tính bằng ms`);
    return d.value;
  };
  const ts = [
    `/* ${DONG_DAU} */`,
    `export const MOTION_DURATION_FAST_MS = ${ms("motion.duration-fast")};`,
    `export const MOTION_DURATION_BASE_MS = ${ms("motion.duration-base")};`,
    `export const MOTION_DURATION_SLOW_MS = ${ms("motion.duration-slow")};`,
    `export const MOTION_DURATION_SCENE_MAX_MS = ${ms("motion.duration-scene-max")};`,
    "",
  ].join("\n");

  return { css, ts };
}

const { css, ts } = sinh();

if (process.argv.includes("--check")) {
  const lech = [];
  for (const [file, noiDung] of [
    [FILE_CSS, css],
    [FILE_TS, ts],
  ]) {
    let disk = null;
    try {
      disk = readFileSync(file, "utf8");
    } catch {
      /* file thiếu ⇒ lệch */
    }
    if (disk !== noiDung) lech.push(file.slice(GOC.length + 1));
  }
  if (lech.length) {
    console.error(`File token sinh KHÔNG khớp nguồn (chạy lại \`node scripts/gen-tokens.mjs\`):\n${lech.map((f) => `  ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.log("File token sinh khớp nguồn.");
} else {
  writeFileSync(FILE_CSS, css);
  writeFileSync(FILE_TS, ts);
  console.log(`Đã ghi ${FILE_CSS.slice(GOC.length + 1)} và ${FILE_TS.slice(GOC.length + 1)}.`);
}
