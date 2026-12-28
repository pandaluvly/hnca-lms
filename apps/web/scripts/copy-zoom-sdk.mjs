// Chép Zoom Meeting SDK (Client View, bản UMD kèm React 18 riêng của SDK) vào `public/zoom/sdk/` để trang
// `/zoom/*.html` tự host cùng origin. COEP `require-corp` không nạp được SDK từ CDN của Zoom, và không import
// `@zoom/meetingsdk` vào Next (React 19 không chạy được bản này).
// Chạy trước `next dev` và `next build` (script `predev`/`prebuild`). Thư mục đích bị .gitignore.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SDK_VERSION = "6.5.0";
const KEEP_LANGUAGES = new Set(["en-US.json", "vi-VN.json"]);

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(webRoot, "public", "zoom", "sdk");
const marker = join(target, ".sdk-version");

const require = createRequire(join(webRoot, "package.json"));
const sdkPackageJson = require.resolve("@zoom/meetingsdk/package.json");
const sdkRoot = dirname(sdkPackageJson);
const installed = JSON.parse(readFileSync(sdkPackageJson, "utf8")).version;
if (installed !== SDK_VERSION) {
  console.error(`copy-zoom-sdk: cần @zoom/meetingsdk ${SDK_VERSION}, đang cài ${installed}.`);
  process.exit(1);
}

if (existsSync(marker) && readFileSync(marker, "utf8").trim() === SDK_VERSION) {
  console.log(`copy-zoom-sdk: đã có SDK ${SDK_VERSION}`);
  process.exit(0);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const dist = join(sdkRoot, "dist");
cpSync(join(dist, `zoom-meeting-${SDK_VERSION}.min.js`), join(target, `zoom-meeting-${SDK_VERSION}.min.js`));
cpSync(join(dist, "ui"), join(target, "ui"), { recursive: true });
cpSync(join(dist, "lib"), join(target, "lib"), {
  recursive: true,
  filter: (source) => !source.includes(`${join("lib", "lang")}/`) || KEEP_LANGUAGES.has(source.split("/").pop() ?? ""),
});
writeFileSync(marker, `${SDK_VERSION}\n`);
console.log(`copy-zoom-sdk: đã chép SDK ${SDK_VERSION} vào public/zoom/sdk`);
