import { createHash } from "node:crypto";

/**
 * SHA-256 hex digest của `content_chunk` GỐC trước khi embed — dùng cho
 * idempotent re-ingest (`docs/spec/07. SPEC-rag.md` §4/§13.12 `RAG-IMPL-03`): nội
 * dung không đổi thì skip gọi lại embedding API. Cùng thuật toán
 * `apps/api/src/common/utils/crypto.util.ts:sha256Hex` (duplicate có chủ đích
 * — 2 app riêng biệt, không share code qua boundary app/app, xem
 * docstring `db.ts`).
 */
export function contentHashHex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * So sánh 2 danh sách hash theo MULTISET (đếm cả trùng lặp), không phải theo
 * Set — bug đã bị `panda-review` (Claude Opus qua Fleet) bắt ở B18 vòng 1:
 * so sánh bằng `Set` + `length` coi `[A,B,B]` và `[A,A,B]` là "giống nhau"
 * (cùng size-2 set `{A,B}`, cùng length 3) dù nội dung chunk đã đổi thật —
 * khiến `ingestLessonResource`/`ingestLessonVideo` bỏ qua re-ingest sai.
 * Sort rồi so từng phần tử mới bắt đúng multiset equality.
 */
export function hashMultisetEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((h, i) => h === sortedB[i]);
}
