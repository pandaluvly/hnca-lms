import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/cohorts/:id/sessions` — lệnh khai sinh số 6
 * (SPEC-web §8 v4.11). Nhận **mảng** để xếp cả khoá trong một lần.
 *
 * Trường request bắt buộc: `lessonId`, `sessionDate`; `durationMinutes` có
 * DEFAULT. Hai cột đầu là `NOT NULL` không DEFAULT ở DDL (migration 003), còn
 * `durationMinutes` được §8 gọi tên tường minh trong precondition.
 *
 * **v4.12 — mở thêm 5 field TUỲ CHỌN** (`SPEC-web` §8 lệnh 6, Panda chốt
 * 06/09/2026): `meetingProvider`, `meetingId`, `meetingUrl`, `meetingPasscode`,
 * `assignmentDeadline`. Trước v4.12 chúng cố ý bị bỏ ra vì §8 không nhắc, và nợ
 * đó được ghi lại đúng ở đây; hệ quả đo được là **không route nào ghi được link
 * vào lớp** — lớp tạo xong học viên không có đường vào. §8 nay liệt kê tường
 * minh, nên đây không còn là tự mở rộng contract.
 *
 * `release_policy` VẪN không nhận: nó là cột có DEFAULT `'scheduled'` và §8 vẫn
 * không nhắc — mở nó ra là chạm vào INV-RAG-001 (chống hỏi trước bài tương lai)
 * mà không có ai duyệt. Còn là nợ, vẫn không tự quyết.
 *
 * Giới hạn độ dài (`.max(50/200/2000)`) freeze ở §8 từ v4.12, KHÔNG ở DDL —
 * cột là `TEXT` không giới hạn. Chặn payload rác ngay cửa rẻ hơn để nó xuống
 * tới DB. Review độc lập vòng 12 đúng khi gọi đây là "tự thu hẹp contract" lúc
 * §8 còn im lặng; cách đóng là ghi vào §8, không phải gỡ giới hạn.
 *
 * `meetingUrl` kiểm `.url()`, `assignmentDeadline` kiểm ISO-8601 có offset —
 * hai thứ này sai định dạng là `400 VALIDATION_FAILED` của pipe, không cần mã
 * riêng vì §8 không freeze mã nào cho chúng. `meetingProvider` KHÔNG ép enum:
 * DDL cố ý không có CHECK (migration 015) vì danh sách nhà cung cấp thay đổi
 * theo thời gian; ép ở đây thì thêm Google Meet lại phải sửa hai chỗ.
 *
 * `durationMinutes` KHÔNG kiểm biên ở đây: §8 freeze mã riêng
 * `400 INVALID_DURATION`, khác `400 VALIDATION_FAILED` của pipe. Schema chỉ
 * ép "là số nguyên"; biên [15, 600] do Service kiểm.
 *
 * `.min(1)`: mảng rỗng không phải "thành công không làm gì" — nó gần như luôn
 * là client gửi nhầm, và trả 201 cho một request không tạo gì là nói dối.
 *
 * Body là MẢNG TRẦN, không bọc `{ sessions: [...] }`: §8 ghi "Nhận **mảng** để
 * xếp cả khoá trong 1 lần". Bọc thêm một lớp key là tự đổi hình dạng contract
 * — review độc lập bắt đúng chỗ này ở bản đầu.
 */
export const cohortSessionItemSchema = z
  .object({
    lessonId: positiveIdString("lessonId must be a positive integer"),
    sessionDate: z.string().datetime({ offset: true }),
    durationMinutes: z.number().int().default(120),
    meetingProvider: z.string().min(1).max(50).nullish(),
    meetingId: z.string().min(1).max(200).nullish(),
    meetingUrl: z.string().url().max(2000).nullish(),
    meetingPasscode: z.string().min(1).max(200).nullish(),
    assignmentDeadline: z.string().datetime({ offset: true }).nullish(),
  })
  .strict();

export const createCohortSessionsBodySchema = z
  .array(cohortSessionItemSchema)
  .min(1)
  .max(100);

export type CohortSessionItem = z.infer<typeof cohortSessionItemSchema>;
export type CreateCohortSessionsBody = z.infer<
  typeof createCohortSessionsBodySchema
>;
