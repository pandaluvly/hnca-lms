import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client, DeleteObjectCommand } from "@aws-sdk/client-s3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function loadDotEnv(envPath) {
  const out = {};
  for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[m[1]] = val;
  }
  return out;
}
const dotenv = loadDotEnv(path.join(__dirname, "..", ".env"));
const client = new S3Client({
  region: "auto",
  endpoint: dotenv.R2_ENDPOINT,
  credentials: { accessKeyId: dotenv.R2_ACCESS_KEY_ID, secretAccessKey: dotenv.R2_SECRET_ACCESS_KEY },
});
const KEY = process.argv[2] || "test-seed/hnca-b2-cong-cu.pdf";
if (KEY.replace(/^\/+/, "").startsWith("zoom-recordings/")) {
  console.error("Từ chối: zoom-recordings/ là bản ghi buổi học giữ vĩnh viễn, chỉ xoá tay ngoài script này.");
  process.exit(1);
}
await client.send(new DeleteObjectCommand({ Bucket: dotenv.R2_BUCKET_NAME, Key: KEY }));
console.log(`✅ đã xoá "${KEY}" khỏi bucket "${dotenv.R2_BUCKET_NAME}".`);
