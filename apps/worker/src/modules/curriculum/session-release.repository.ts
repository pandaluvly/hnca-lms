// `SPEC-worker-release-session.md` §2 — bật `cohort_sessions.released_at` khi
// tới giờ. Đây là cột mà TOÀN BỘ repo chỉ ĐỌC, chưa từng có ai GHI (đo 07/09:
// 6 nơi đọc, 0 nơi ghi) — nên `is_released` của R-03 vĩnh viễn false và học
// viên không bao giờ thấy link phòng học. File này là chỗ ghi duy nhất.
//
// BỐN thứ cố ý làm trong MỘT câu SQL, không tách ra JS:
//
// 1. **Toàn bộ vị từ nằm trong `WHERE` của chính câu `UPDATE`** — không
//    `SELECT` trước rồi mới ghi. Check-then-write KHÔNG khoá row: hai instance
//    worker cùng tick sẽ cùng thấy `released_at IS NULL` và cùng ghi. Bài học
//    này repo đã trả giá ba lần (`mot-cau-ghi-khong-co-nghia-la-an-toan`).
//    Advisory lock ở tầng cron là lớp thứ hai, KHÔNG phải lý do để bỏ CAS ở đây.
//
// 2. **`now()` là đồng hồ của DATABASE**, không phải `new Date()` của tiến
//    trình. Cùng lý do `cohorts.repository.ts:551` đã chốt cho `is_released`:
//    worker chạy trên container khác DB, hai đồng hồ lệch nhau là buổi mở
//    sớm/muộn mà không ai truy được lý do. Đây là chốt được canh bằng mutation
//    test (`R-08`) — đổi sang giờ tiến trình PHẢI có test đỏ.
//
// 3. **`release_policy = 'scheduled'` là allowlist, không phải blocklist.**
//    Viết `<> 'locked'` sẽ vô tình tự mở cả `'manual_open'` — mà `manual_open`
//    nghĩa là NGƯỜI quyết định mở, không phải "được phép mở tự động". Đây là ca
//    dễ sai nhất trong file này (`R-04`).
//
// 4. **Chốt chặn quá khứ (`RELEASE_GRACE_HOURS`)** — xem §2.4. Không có nó,
//    worker ngưng vài ngày rồi sống lại sẽ mở HÀNG LOẠT buổi đã qua trong một
//    tick, lộ tên bài của toàn bộ giáo trình còn lại. Đó đúng là thứ
//    `INV-RAG-001` sinh ra để chặn — job không được tự phá.

import type { PoolClient } from "pg";

export interface SessionReleaseParams {
  /** Mở trước giờ học bao nhiêu phút. HỢP ĐỒNG với `SPEC-web-ui §4.2.1`. */
  readonly leadMinutes: number;
  /** Buổi đã kết thúc quá bấy nhiêu giờ thì KHÔNG tự mở nữa (§2.4). */
  readonly graceHours: number;
}

export interface ReleasedSession {
  readonly id: string;
  readonly cohortId: string;
  readonly sessionDate: Date;
}

/**
 * Mở mọi buổi đủ điều kiện trong đúng một câu lệnh. Trả về danh sách buổi vừa
 * mở (rỗng là trạng thái BÌNH THƯỜNG — phần lớn tick không có gì để mở).
 *
 * Lớp `draft` chưa tới lúc học nên không buổi nào của nó được mở; vị từ lớp nằm
 * trong `WHERE` của chính câu UPDATE như mọi vị từ khác (đọc trạng thái lớp ở
 * câu riêng rồi mới ghi sẽ lệch khi lớp đổi trạng thái giữa hai câu).
 *
 * `id`/`cohort_id` trả về dạng chuỗi: cột là `BIGINT`, và `node-postgres` trả
 * BIGINT về string để không mất chính xác. KHÔNG ép sang `number` ở đây — chỉ
 * dùng để log.
 */
export async function releaseDueSessions(
  client: PoolClient,
  params: SessionReleaseParams,
): Promise<ReleasedSession[]> {
  const { rows } = await client.query<{ id: string; cohort_id: string; session_date: Date }>(
    `UPDATE lop_hoc.cohort_sessions
        SET released_at = now(),
            updated_at  = now()
      WHERE released_at IS NULL
        AND release_policy = 'scheduled'
        AND EXISTS (
          SELECT 1 FROM lop_hoc.cohorts c
           WHERE c.id = lop_hoc.cohort_sessions.cohort_id
             AND c.status <> 'draft'
        )
        AND session_date <= now() + make_interval(mins => $1::int)
        AND session_date + make_interval(mins => duration_minutes)
            > now() - make_interval(hours => $2::int)
      RETURNING id, cohort_id, session_date`,
    [params.leadMinutes, params.graceHours],
  );

  return rows.map((r) => ({ id: r.id, cohortId: r.cohort_id, sessionDate: r.session_date }));
}

/**
 * Buổi ĐÁNG LẼ phải mở nhưng đã rơi ra ngoài cửa sổ grace (§2.4) — job cố ý
 * KHÔNG tự mở, nhưng phải NÓI RA. Im lặng bỏ qua là đúng loại hỏng âm thầm
 * repo này đi bắt: buổi học đã trôi qua mà không ai biết link chưa từng hiện.
 *
 * Chỉ báo buổi của lớp chưa lưu trữ, không phải nháp và buổi chưa huỷ (§2.4): ba
 * loại đó không có gì để mở nên không phải "bị lỡ".
 *
 * Chỉ đọc, không ghi. Gọi sau `releaseDueSessions` trong cùng tick.
 */
export async function findMissedSessions(
  client: PoolClient,
  params: SessionReleaseParams,
): Promise<ReleasedSession[]> {
  const { rows } = await client.query<{ id: string; cohort_id: string; session_date: Date }>(
    `SELECT s.id, s.cohort_id, s.session_date
       FROM lop_hoc.cohort_sessions s
       JOIN lop_hoc.cohorts c ON c.id = s.cohort_id
      WHERE s.released_at IS NULL
        AND s.release_policy = 'scheduled'
        AND s.status <> 'cancelled'
        AND c.status <> 'archived'
        AND c.status <> 'draft'
        AND s.session_date + make_interval(mins => s.duration_minutes)
            <= now() - make_interval(hours => $1::int)`,
    [params.graceHours],
  );

  return rows.map((r) => ({ id: r.id, cohortId: r.cohort_id, sessionDate: r.session_date }));
}
