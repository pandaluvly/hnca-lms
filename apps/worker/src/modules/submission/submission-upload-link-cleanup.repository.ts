// Dọn `lop_hoc.submission_upload_links` (migration 043): xoá link đã hết hạn hoặc đã dùng quá
// `graceHours`. Link còn hạn và chưa dùng không bao giờ khớp điều kiện. Chỉ đụng đúng bảng này —
// không bài nộp, không upload_intents, không object R2.
//
// Điều kiện lặp lại ở câu DELETE ngoài: nếu một dòng bị đổi giữa lúc chọn và lúc xoá, Postgres đánh
// giá lại điều kiện trên bản mới nhất của dòng đó thay vì xoá theo id đã chọn.

import type { PoolClient } from "pg";

export interface SubmissionUploadLinkCleanupOptions {
  readonly graceHours: number;
  /** Trần số dòng xoá trong một lần gọi — tồn đọng lớn được dọn dần qua nhiều nhịp. */
  readonly batchSize: number;
}

/** Số link đã xoá. */
export async function deleteStaleSubmissionUploadLinks(
  client: PoolClient,
  options: SubmissionUploadLinkCleanupOptions,
): Promise<number> {
  const { rowCount } = await client.query(
    `WITH stale AS (
       SELECT id
         FROM lop_hoc.submission_upload_links
        WHERE expires_at < now() - make_interval(hours => $1::int)
           OR (used_at IS NOT NULL AND used_at < now() - make_interval(hours => $1::int))
        ORDER BY id
        LIMIT $2::int
     )
     DELETE FROM lop_hoc.submission_upload_links l
      USING stale
      WHERE l.id = stale.id
        AND (l.expires_at < now() - make_interval(hours => $1::int)
             OR (l.used_at IS NOT NULL AND l.used_at < now() - make_interval(hours => $1::int)))`,
    [options.graceHours, options.batchSize],
  );
  return rowCount ?? 0;
}
