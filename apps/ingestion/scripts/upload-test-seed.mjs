// Upload PDF test lên R2 thật, khớp storage_key của lesson_resources vừa seed
// vào hnca_b2_test (test-seed/hnca-b2-cong-cu.pdf). CHỈ dùng cho smoke test
// ingestion pipeline — không phải nội dung khoá học thật.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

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
const R2_ACCESS_KEY_ID = dotenv.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = dotenv.R2_SECRET_ACCESS_KEY;
const R2_ENDPOINT = dotenv.R2_ENDPOINT;
const R2_BUCKET_NAME = dotenv.R2_BUCKET_NAME;

const SRC_PDF = process.argv[2];
const STORAGE_KEY = process.argv[3] || "test-seed/hnca-b2-cong-cu.pdf";

if (!SRC_PDF) {
  console.error("Usage: node upload-test-seed.mjs <path-to-pdf> [storage_key]");
  process.exit(1);
}

const client = new S3Client({
  region: "auto",
  endpoint: R2_ENDPOINT,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
});

async function main() {
  const body = fs.readFileSync(SRC_PDF);
  console.log(`1) Upload "${SRC_PDF}" (${body.length} bytes) → key "${STORAGE_KEY}"...`);
  await client.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: STORAGE_KEY,
      Body: body,
      ContentType: "application/pdf",
    }),
  );
  console.log("   ✅ upload OK.");
}

main().catch((err) => {
  console.error("❌ FAILED:", err.message || err);
  console.error("  name:", err.name, " code:", err.Code || err.code);
  console.error("  $metadata:", JSON.stringify(err.$metadata));
  if (err.$response) console.error("  raw body:", err.$response.body);
  console.error(err.stack);
  process.exit(1);
});
