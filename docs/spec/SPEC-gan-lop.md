# SPEC — A5 Gán lớp cho học viên chưa có lớp (Panda đã chốt §6 ngày 26/10; hợp đồng route ở `docs/spec/SPEC-web.md` R-51 và dòng `POST /v1/cohorts/:cohortId/enrollments/existing-user`)

> Rủi ro 🔴: đổi API + ghi dữ liệu khách (ghi danh). §6 đã chốt (xem cuối file); API T1 đã hiện thực, web làm ở T2.
> Mẫu: file `osA7JWL0T6K39uvO2pBPRo`, trang "Đề xuất", y≈16000: `110:685` (danh sách), `110:804` (chọn lớp),
> ghi chú `111:767`. Nguồn: `.ai/BAN-GIAO-2026-10-26-viec-treo-va-figma.md` A5.

## 1. Hiện trạng (đo 26/10)
- `/quan-tri` khối "Học viên chưa được gán lớp" (`components/staff/AdminOverview.tsx`) chỉ in tên; dữ liệu từ
  `GET /v1/admin/overview` → `attention.learners_without_class` = `{ count, sample[≤20]: { user_id, display_name } }`.
  Định nghĩa (`admin-overview.repository.ts`): có `user_roles.role = 'student'` VÀ không có enrollment `pending|active`.
- Prod: 4 người — 2 `withdrawn`, 1 `suspended`, 1 chưa từng có enrollment. Ai cũng có email, 2/4 có SĐT.
- Không có màn hay API nào gán một user CÓ SẴN vào lớp. Đường ghi danh duy nhất cho admin là `POST /v1/enrollments`
  (`@Roles("academic_admin")`, body `{ cohortId, email, hoTen, sdt?, dongYNhanTin }`), lõi
  `EnrollmentService.createEnrollment`: khoá lớp `FOR UPDATE` → trạng thái ∈ `ENROLLABLE_COHORT_STATUSES` → có
  `zalo_group_invite_url` → sĩ số (`active|suspended` + đơn giữ chỗ còn hạn) → `provisionStudent` → INSERT enrollment
  `active` → outbox `enrollment.created` (email vào học, mời nhóm Zalo). Không ghi `audit_logs`.
- Ràng buộc: `UNIQUE(user_id, cohort_id)` trên `lop_hoc.enrollments`; test bất biến
  `tests/invariants/enrollment-write-paths.test.mjs` khoá danh sách đường INSERT enrollment / gọi `provisionStudent`.

## 2. Luồng (theo mẫu)
1. `/quan-tri` khối "Học viên chưa được gán lớp" thêm link "Gán lớp"; `/quan-tri/hoc-vien` thêm thẻ link cùng đích.
2. Màn danh sách `/quan-tri/hoc-vien/chua-co-lop`: mỗi dòng tên, email, chip ghi danh gần nhất ("Đã rút · <mã lớp>",
   "Tạm dừng · <mã lớp>", "Chưa từng có lớp"), nút "Gán lớp". Rỗng ⇒ EmptyState "Mọi học viên đều đã có lớp".
3. Màn chọn lớp `/quan-tri/hoc-vien/chua-co-lop/[userId]`: lớp có trạng thái ∈ `ENROLLABLE_COHORT_STATUSES`; mỗi lựa
   chọn: mã · tên lớp, ngày khai giảng, chỗ đã dùng/sĩ số, chip trạng thái. Lớp đủ chỗ hoặc thiếu link nhóm Zalo ⇒
   không chọn được, ghi lý do. Nút "Gán vào <mã lớp>" + câu hậu quả ("vào lớp ngay, nhận email vào học và lời mời
   nhóm Zalo"). Thành công ⇒ về danh sách, banner "Đã gán <tên> vào <mã lớp>". Lỗi ⇒ câu theo mã lỗi (§3).

## 3. API đề xuất
- `GET /v1/admin/learners-without-class?cursor=` — `@Roles("academic_admin", "super_admin")` (theo §6.4). Trả
  `{ items: [{ user_id, ho_ten, email, sdt, last_enrollment: { cohort_code, status } | null }], next_cursor }`,
  cùng định nghĩa "chưa có lớp" với overview (một nguồn SQL dùng chung, không chép).
- `POST /v1/cohorts/:id/enrollments/existing-user` body `{ user_id }` — cùng vai. Tái dùng lõi `createEnrollment`
  (tách phần sau `provisionStudent` thành hàm dùng chung nhận `userId`), giữ thứ tự khoá lớp → trạng thái → Zalo →
  sĩ số → ghi → outbox trong một transaction. Không nhận/ghi `ho_ten`, `sdt`, `email` (không sửa hồ sơ khách).
  Lỗi: `COHORT_NOT_FOUND` 404, `USER_NOT_FOUND`/`NOT_A_STUDENT` 404, `COHORT_NOT_ACCEPTING` 409,
  `COHORT_MISSING_ZALO_GROUP` 409, `COHORT_FULL` 409, `ALREADY_ENROLLED` 409 (đã `pending|active` ở lớp này).
- Cập nhật allow-list `enrollment-write-paths.test.mjs` (đường thứ ba) và `SPEC-web.md` bảng route (file này được test
  đọc thẳng — memory `spec-web-md-la-file-code-cung`).

## 4. Test bắt buộc (DB thật)
- Gán thành công: enrollment `active` + `activated_at`, đúng một outbox `enrollment.created`, hồ sơ user không đổi.
- Mỗi mã lỗi §3 có một ca, DB không đổi sau lỗi. Hai request song song vào lớp còn 1 chỗ ⇒ đúng một thành công
  (khoá `FOR UPDATE`, không check-then-write).
- Người có enrollment `withdrawn` ở chính lớp đó ⇒ theo §6.1.
- Vai: `trainer`, `mentor`, `student` ⇒ 403; danh sách không lộ người có role khác `student`.
- Web: danh sách, chọn lớp (lớp mờ có lý do), banner thành công, câu lỗi theo mã.

## 5. Ngoài phạm vi
Tạo học viên mới (đã có `POST /v1/enrollments`), chuyển lớp, gỡ khỏi lớp, sửa hồ sơ, gán hàng loạt.

## 6. Panda cần chốt trước khi code
1. Người từng rút/tạm dừng ở **chính** lớp được chọn: mở lại ghi danh cũ (đổi trạng thái về `active`) hay chặn bằng
   `ALREADY_ENROLLED`? DB chỉ cho một ghi danh/người/lớp.
2. Gán có phát `enrollment.created` (email vào học + mời Zalo) như ghi danh thường không? Đề xuất: có.
3. Có ghi `audit_logs` cho lệnh gán không? Đề xuất: có (ghi dữ liệu khách do staff bấm tay).
4. Vai được gán: chỉ `academic_admin` như `POST /v1/enrollments`, hay thêm `super_admin`?

### Đã chốt (Panda, 26/10/2026)
1. Ghi danh `withdrawn`/`suspended` ở **chính** lớp được chọn ⇒ mở lại về `active`; `completed`/`refunded`/`transferred`/`deferred` ⇒ `409 ENROLLMENT_NOT_REOPENABLE` (`deferred` chặn vì bảo lưu đã cấp tín dụng học phí — Control chốt an toàn 26/10, chờ Panda nếu muốn xử lý bảo lưu); `pending`/`active` ⇒ `409 ALREADY_ENROLLED`.
2. Gán (mới hoặc mở lại) phát `enrollment.created` ⇒ email vào học + lời mời nhóm Zalo. Ghi danh mở lại dùng khoá dedupe email `enrollment:<id>:email:reopened:<activated_at>`.
3. Có ghi `audit_logs` (`web.enrollment.assign_existing_user`).
4. Vai: `academic_admin` và `super_admin`.

Hình dạng thực thi khác bản nháp §3: danh sách trả envelope `{ success, next_cursor, data: [...] }` (như các route list khác) với `last_enrollment: { cohort_id, cohort_code, status } | null`; POST nhận `user_id`, trả snake_case `{ id, user_id, cohort_id, status, activated_at, reopened, previous_status }` (`201` mới / `200` mở lại); người dùng không phải học viên ⇒ `404 USER_NOT_FOUND` (không có mã `NOT_A_STUDENT`).
