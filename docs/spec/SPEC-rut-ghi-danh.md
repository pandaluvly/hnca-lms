# SPEC — Rút ghi danh (`withdrawn`) — 🔴 (Panda duyệt hướng 27/10)

## 1. Vì sao
Ghi danh chỉ có suspend/reactivate/defer/refund. `suspended` vẫn chiếm chỗ INV-006 và vẫn hiện ở danh sách tiến độ
lớp, `/lop-cua-toi` (nhóm vào được), lịch học. Cần một lệnh quản trị cho học viên thôi học hẳn mà không hoàn tiền.
Ca đầu tiên: rút tài khoản thử của chủ hệ thống khỏi CB-K02 (enrollment `12`, hiện `suspended` từ 24/10).

## 2. Lệnh
`POST /v1/enrollments/:id/withdraw`, body `{ reason: string }` (Zod `.strict()`, trim 1–500 ký tự).
- Actor: `academic_admin`, `super_admin` (giống suspend/reactivate).
- Nguồn hợp lệ: `active`, `suspended`. Mọi trạng thái khác (`pending`, `completed`, `deferred`, `transferred`,
  `refunded`, `withdrawn`) ⇒ `409 INVALID_STATE_TRANSITION`. Không có ⇒ `404 NOT_FOUND`.
- Một transaction: CAS `UPDATE lop_hoc.enrollments SET status='withdrawn', updated_at=now() WHERE id=:id AND status IN
  ('active','suspended') RETURNING id, status, <status cũ>` (lấy status cũ bằng `FOR UPDATE` trước hoặc CTE) ⇒
  audit `web.enrollment.withdraw` (`before_state {status: <cũ>}`, `after_state {status:'withdrawn'}`, `reason`).
- Response 200 `{ id, status: "withdrawn" }` (cùng `EnrollmentActionResponseDto`).
- Không khoá dòng cohort: giảm số chỗ không tạo overbooking.
- Outbox `enrollment.withdrawn` payload `{ enrollment_id, cohort_id, user_id }` (không có `reason`) ⇒ worker
  `NOTIFICATION_FANOUT` gửi email + thông báo "Đã rút khỏi lớp học" cho học viên. Gỡ khỏi nhóm Zalo lớp làm tay.
- Web: nút "Rút khỏi lớp" ở trang quản trị học viên (PR riêng, sau PR API).
- Không đụng `lop_hoc.hoc_bu`, bài nộp, điểm danh, tiến độ — giữ lịch sử. Học bù `da_xep` của ghi danh này tự rơi vì
  mọi đường đọc học bù lọc ghi danh gốc `active|completed`.

## 3. Hệ quả đọc (không phải sửa — chỉ kiểm bằng test)
- INV-006 (`countConsumedSeatsByCohort`) chỉ đếm `active|suspended` ⇒ trả chỗ ngay.
- Tiến độ lớp/danh sách học viên của staff, lịch học, buổi học, bot/MCP/trợ lý: đều lọc `active|completed|suspended`
  hoặc hẹp hơn ⇒ ghi danh biến mất.
- `/lop-cua-toi`: `withdrawn` rơi vào nhóm `da_roi` (nhãn "Đã rút"), không còn lối vào lớp.
- Mở lại: `POST /v1/cohorts/:cohortId/enrollments/existing-user` đã nhận `withdrawn` ⇒ `active`, cần suất mới.

## 4. Đường ghi (`tests/invariants/enrollment-write-paths.test.mjs`)
Thêm canh: câu `SET status = 'withdrawn'` chỉ nằm ở `enrollment.repository.ts`, và chỉ `EnrollmentService.withdrawEnrollment`
gọi nó. Cập nhật đầu file ghi đường mới.

## 5. Hợp đồng/tài liệu phải sửa cùng
- `docs/spec/SPEC-web.md` §8 (bảng lệnh) thêm dòng route (file này được test đọc — kiểm `spec-web-*.spec.ts`).
- Route metadata spec (`enrollment.routes.metadata.spec.ts`) có route mới + roles.

## 6. Test (DB thật)
1. `active` ⇒ `withdrawn`, audit đúng before/after/reason, số chỗ INV-006 giảm 1.
2. `suspended` ⇒ `withdrawn`, số chỗ giảm 1.
3. `completed`/`refunded`/`deferred`/`withdrawn`/`pending` ⇒ 409, không ghi audit, status không đổi.
4. id không có ⇒ 404.
5. Sau rút: `findUpcomingSessionsForStudent` ⇒ `NOT_ENROLLED`; danh sách học viên staff không còn; R-03 ⇒ 404.
6. Mở lại qua existing-user ⇒ `active` (đã có test, chạy lại).
7. HTTP thật qua guard: `trainer`/`student`/`finance_admin` ⇒ 403; body thiếu/thừa field ⇒ 400.
8. Hai lệnh rút song song trên cùng id ⇒ một 200, một 409 (CAS).

## 7. Sau merge
Gọi `POST /v1/enrollments/12/withdraw` (hoặc bấm nút web nếu PR web đã lên) `{ "reason": "Tài khoản thử, rút trước khai giảng 30/10" }` bằng tài khoản quản
trị của Panda (tab Orca, như 24/10). Kiểm bằng SELECT prod: `status='withdrawn'`, có dòng audit.
