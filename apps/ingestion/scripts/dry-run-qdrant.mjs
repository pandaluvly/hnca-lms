// Dry-run smoke test cho Qdrant — dùng nội dung file B2-cong-cu-va-tri-thuc-noi-bo.pptx
// làm dữ liệu test. KHÔNG đụng collection thật `curriculum_chunks` — ghi vào
// collection riêng `dryrun_smoke_test` rồi xoá sạch cuối bài, không để lại rác.
//
// Tự đọc GEMINI_API_KEY (và QDRANT_URL/QDRANT_API_KEY nếu có) từ
// apps/ingestion/.env — chỉ cần truyền QDRANT_URL trên dòng lệnh nếu .env
// chưa có:
//
//   cd ~/Dev/projects/hnca/apps/ingestion
//   QDRANT_URL="http://<host-hoặc-domain-public-của-qdrant>:6333" node scripts/dry-run-qdrant.mjs
//
// QDRANT_API_KEY đọc từ apps/ingestion/.env (KHÔNG hardcode key thật trong
// file này — file này commit vào git). Truyền QDRANT_API_KEY=... trên dòng
// lệnh nếu .env chưa có hoặc key đã đổi.
//
// Nếu QDRANT_URL là host nội bộ Docker (qdrant:6333), Panda chạy script này
// NGOÀI container Coolify nên phải dùng URL/port public trỏ vào Qdrant thay
// vì hostname nội bộ đó.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadDotEnv(envPath) {
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[m[1]] = val;
  }
  return out;
}

const dotenv = loadDotEnv(path.join(__dirname, "..", ".env"));

const QDRANT_URL = process.env.QDRANT_URL || dotenv.QDRANT_URL;
const QDRANT_API_KEY = process.env.QDRANT_API_KEY || dotenv.QDRANT_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || dotenv.GEMINI_API_KEY;
const COLLECTION = "dryrun_smoke_test";

if (!QDRANT_URL || !QDRANT_API_KEY || !GEMINI_API_KEY) {
  console.error("Thiếu env: cần QDRANT_URL, QDRANT_API_KEY, GEMINI_API_KEY (đọc từ apps/ingestion/.env hoặc truyền tay).");
  console.error({ QDRANT_URL: !!QDRANT_URL, QDRANT_API_KEY: !!QDRANT_API_KEY, GEMINI_API_KEY: !!GEMINI_API_KEY });
  process.exit(1);
}

function mask(s) {
  if (s.length <= 10) return "***";
  return `${s.slice(0, 6)}...${s.slice(-4)} (dài ${s.length} ký tự)`;
}
console.log(`[debug] GEMINI_API_KEY đọc được: ${mask(GEMINI_API_KEY)}`);
console.log(`[debug] QDRANT_URL: ${QDRANT_URL}`);

function qHeaders() {
  return { "Content-Type": "application/json", "api-key": QDRANT_API_KEY };
}

async function embed(text) {
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
      body: JSON.stringify({ content: { parts: [{ text }] }, taskType: "RETRIEVAL_DOCUMENT" }),
    },
  );
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${await res.text()}`);
  const body = await res.json();
  const values = body.embedding?.values;
  if (!values?.length) throw new Error("Gemini: không có embedding trả về");
  return values;
}

async function main() {
  console.log(`1) Đọc nội dung slide từ content-dump.txt...`);
  const raw = fs.readFileSync(new URL("./content-dump.txt", import.meta.url), "utf-8");
  const slides = raw
    .split(/<!--\s*Slide number:\s*\d+\s*-->/)
    .map((s) => s.trim())
    .filter((s) => s.length > 40)
    .slice(0, 5); // chỉ lấy 5 slide đầu có nội dung — dry-run, không cần hết
  console.log(`   → lấy ${slides.length} chunk test.`);

  console.log(`2) Embed ${slides.length} chunk qua Gemini...`);
  const vectors = [];
  for (const [i, text] of slides.entries()) {
    const v = await embed(text);
    vectors.push(v);
    console.log(`   chunk ${i + 1}/${slides.length} — vector dim ${v.length}`);
  }

  console.log(`3) Tạo collection test "${COLLECTION}" trên Qdrant (${QDRANT_URL})...`);
  const createRes = await fetch(`${QDRANT_URL}/collections/${COLLECTION}`, {
    method: "PUT",
    headers: qHeaders(),
    body: JSON.stringify({ vectors: { size: vectors[0].length, distance: "Cosine" } }),
  });
  if (!createRes.ok) throw new Error(`createCollection HTTP ${createRes.status}: ${await createRes.text()}`);
  console.log("   ✅ collection tạo/tồn tại OK.");

  console.log(`4) Upsert ${slides.length} điểm test...`);
  const points = slides.map((text, i) => ({
    id: i + 1,
    vector: vectors[i],
    payload: { source: "dry-run-b2-deck", slide_index: i, text_preview: text.slice(0, 120) },
  }));
  const upsertRes = await fetch(`${QDRANT_URL}/collections/${COLLECTION}/points?wait=true`, {
    method: "PUT",
    headers: qHeaders(),
    body: JSON.stringify({ points }),
  });
  if (!upsertRes.ok) throw new Error(`upsert HTTP ${upsertRes.status}: ${await upsertRes.text()}`);
  console.log("   ✅ upsert OK.");

  console.log(`5) Query lại bằng vector của chunk đầu tiên (kỳ vọng match chính nó)...`);
  const searchRes = await fetch(`${QDRANT_URL}/collections/${COLLECTION}/points/search`, {
    method: "POST",
    headers: qHeaders(),
    body: JSON.stringify({ vector: vectors[0], limit: 3, with_payload: true }),
  });
  if (!searchRes.ok) throw new Error(`search HTTP ${searchRes.status}: ${await searchRes.text()}`);
  const searchBody = await searchRes.json();
  for (const r of searchBody.result ?? []) {
    console.log(`   score=${r.score.toFixed(4)}  slide_index=${r.payload?.slide_index}  "${r.payload?.text_preview?.slice(0, 60)}..."`);
  }

  console.log(`6) Dọn dẹp — xoá collection test "${COLLECTION}"...`);
  const delRes = await fetch(`${QDRANT_URL}/collections/${COLLECTION}`, { method: "DELETE", headers: qHeaders() });
  if (!delRes.ok) throw new Error(`delete collection HTTP ${delRes.status}: ${await delRes.text()}`);
  console.log("   ✅ đã xoá, không để lại rác.");

  console.log("\n🎉 DRY RUN PASS — Qdrant + Gemini embedding pipeline hoạt động thật, kết nối OK.");
}

main().catch((err) => {
  console.error("\n❌ DRY RUN FAILED:", err.message || err);
  process.exit(1);
});
