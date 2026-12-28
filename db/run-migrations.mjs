// Chạy tất cả file .sql trong db/migrations/ theo thứ tự tên file.
// Dùng 1 lần khi dựng DB mới, hoặc mỗi khi thêm file migration mới.
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";

const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

const dir = new URL("./migrations/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

for (const file of files) {
  console.log(`→ chạy ${file}`);
  const sql = readFileSync(new URL(file, dir), "utf8");
  await client.query(sql);
}

await client.end();
console.log("Xong toàn bộ migration.");
