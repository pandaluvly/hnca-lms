/**
 * Tập đóng `action` của `he_thong.audit_logs` — `docs/spec/08. SPEC-security.md`
 * §7.3 (ma trận 10 command bắt buộc ghi audit, Panda approve 2026-08-24).
 *
 * CÙNG PATTERN với `API_EMITTABLE_EVENT_TYPES` (`../events/outbox-event.types.ts`)
 * và `HNCA_ERROR_CODES`: union ép compile-time, KHÔNG truyền chuỗi tự do —
 * drift chính tả sẽ làm route đọc R-38 lọc sai âm thầm.
 *
 * **Tiền tố nguồn request là BẮT BUỘC** (Panda chốt 2026-08-27, PLAN
 * `.ai/PLAN-audit-trail-phase3.md` §5 #F): `web.` = đi qua `AuthGuard` +
 * session Web; `bot.` = đi qua Bot Gateway (`BotIngressClassGuard`, không có
 * session actor); `website.` = server website bán khoá gọi route ký HMAC
 * (`WebsiteOrderSignatureGuard`, không có actor). KHÔNG phân biệt nguồn bằng `reason` — `reason` là dữ liệu
 * nghiệp vụ do người dùng nhập, không phải metadata hệ thống. Tiền tố phải
 * viết THẲNG trong literal dưới đây, KHÔNG ghép chuỗi lúc runtime.
 *
 * Tiền tố của mỗi action bám theo route THẬT đang tồn tại, không phải theo
 * tên command trong spec: chỉ `escalation staff reply` đi đường Bot Gateway
 * (`POST /v1/bot/escalations/staff-reply`) nên mang tiền tố `bot.`; 7 command
 * còn lại là route Web (§5 #B — spec §7.3 ghi `POST /v1/escalations/:id/reply`
 * nhưng route đó KHÔNG tồn tại trong code).
 *
 * 2/10 command của §7.3 (`duyệt thanh toán thủ công`, `gán/thu hồi role`)
 * CHƯA có route freeze ⇒ KHÔNG khai ở đây (§5 #C) — thêm khi route thật ra đời.
 *
 * Lô 3a (`.ai/PLAN-audit-trail-phase3.md` §1) retrofit 2 action đầu tiên; lô
 * 3b (cùng PLAN) retrofit 6 action còn lại — tập đóng này đã khai đủ cả 8 từ
 * lô 3a nên lô 3b không cần sửa lại danh sách, chỉ retrofit call site.
 */
export const AUDIT_ACTIONS = [
  // Lô 3a — đã retrofit
  "web.curriculum_version.publish",
  "web.curriculum_version.clone",
  // Lô 3b — đã retrofit
  "web.cohort.open_enrollment",
  "web.cohort.return_to_draft",
  "web.cohort_session.reschedule",
  "web.assignment_submission.review",
  "web.enrollment.refund",
  "web.enrollment.defer",
  "bot.escalation_ticket.staff_reply",
  // v2.6 (Việc 4) — `POST /v1/cohorts/:id/telegram-contexts`, NGOÀI 10 command
  // gốc §7.3 nhưng vẫn audit theo tinh thần chung "mọi thao tác quản trị"
  // (cross-core-bot mô tả `audit_logs`) — xem
  // `.ai/PLAN-telegram-contexts-write-path.md §2`.
  "web.cohort.provision_telegram_group_context",
  "web.cohort.provision_staff_operations_context",
  // v4.14 (`DR-staff-readmodel-luot-1.md` D4/D6) — hai lệnh staff lượt 1.
  // Tên theo đúng quy ước `web.<resource>.<verb>` của các dòng trên; SSoT
  // (`SPEC-web.md §8`) mô tả hành vi và bắt ghi audit nhưng KHÔNG đặt tên
  // chuỗi action, nên hai tên này do delivery run đặt — xem plan §SL-5.
  // KHÔNG dùng lại `web.cohort_session.reschedule` cho việc mở buổi: ghi sai
  // loại thao tác quản trị vào dấu vết kiểm toán.
  "web.cohort_session.release",
  "web.cohort.assign_trainer",
  "web.cohort.grant_curriculum_access",
  "web.cohort.revoke_curriculum_access",
  "web.cohort.set_zalo_group_invite_url",
  // Gửi email nhắc học viên chưa nhắn Bé Thông (`.ai/DC-email-vao-hoc-va-lien-ket-zalo.md` §4).
  // Dòng audit gần nhất của action này còn là chốt "mỗi lớp ≤ 1 lượt/giờ".
  "web.cohort.send_zalo_link_reminders",
  // Quản trị bật/tắt hỏi Bé Thông của lớp và sửa hạn nộp từng buổi — `.ai/DC-co-hoi-be-thong-va-han-nop-bai.md`.
  "web.cohort.set_hoi_be_thong",
  // Quản trị bật/tắt Zoom tự động của lớp — `.ai/DC-zoom-buoc-1.md` QĐ10.
  "web.cohort.set_zoom_auto",
  "web.cohort_session.set_assignment_deadline",
  "web.cohort_session.set_bai_tap_bat_buoc",
  // Admin xếp / huỷ học bù cho một buổi vắng (`.ai/DR-hoc-bu-bat-buoc.md` §B).
  "web.hoc_bu.assign",
  "web.hoc_bu.cancel",
  // Staff ghi link recording — `SPEC-web.md §8` (v4.15.2, 2026-09-11), DR-web-hoc-vien-v1 D4,
  // PLAN-web-hoc-vien-A-api Việc 5.
  "web.cohort_session.set_recording",
  // Staff thêm/sửa/ẩn chương của bản ghi buổi — `.ai/DC-zoom-buoc-1.md` T12.
  "web.cohort_session.set_video_chapter",
  // Admin/giảng viên được gán lớp tải file bản ghi buổi (MP4, M4A, VTT, SRT) — `.ai/PLAN-staff-ghi-hinh-khao-sat.md` A.
  "web.cohort_session.download_recording",
  // Admin/giảng viên được gán lớp tải file RIÊNG của bản ghi (tiếng từng người, timeline, chat, tóm tắt AI) — `.ai/DC-zoom-keo-het-file-ghi-hinh.md` H4.
  "web.cohort_session.download_recording_rieng",
  // Quản trị duyệt mốc cắt đầu/cuối video buổi học trước khi mở cho học viên — `.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3.
  // Duyệt qua Zalo ("ok") dùng cùng action, khác `kenh`.
  "web.cohort_session.duyet_video_cat",
  // Staff khoá/mở lại học viên — DR-web-hoc-vien-v1 D15, PLAN-web-hoc-vien-C Việc 4.
  "web.enrollment.suspend",
  "web.enrollment.reactivate",
  // Staff rút học viên khỏi lớp (không hoàn tiền) — `docs/spec/SPEC-rut-ghi-danh.md`.
  "web.enrollment.withdraw",
  // Staff gán học viên có sẵn vào lớp (mới hoặc mở lại ghi danh cũ) — `docs/spec/SPEC-gan-lop.md`.
  "web.enrollment.assign_existing_user",
  // Staff sửa địa điểm buổi offline/hybrid — DR-web-hoc-vien-v1 §7 D16, PLAN-web-hoc-vien-F-offline
  // Task 1.
  "web.cohort_session.set_location",
  // Staff mở màn check-in QR xoay vòng — DR-web-hoc-vien-v1 §7 D17, PLAN-web-hoc-vien-F-offline
  // Task 3. Học viên tự check-in KHÔNG ghi audit (không phải "thao tác quản trị" — cùng lý do
  // POST /v1/assignments/:id/submissions và POST /v1/me/notifications/:id/read không ghi audit).
  "web.cohort_session.open_checkin",
  // Quản trị sửa tay điểm danh — `.ai/DC-sua-tay-diem-danh.md`: gán/bỏ gán khoảng Zoom và ghi đè trạng thái một học viên.
  "web.attendance.assign_intervals",
  "web.attendance.unassign_intervals",
  "web.attendance.override_status",
  "web.attendance.recompute_session",
  // C1 T5 — staff xác nhận một lesson có policy `manual` đã hoàn thành.
  "web.lesson_progress.manual_complete",
  "web.zalo_staff_group.add",
  "web.zalo_staff_group.remove",
  // Staff console for website orders — `.ai/DR-website-orders-needs-review.md` §3.
  "web.website_order.reprocess",
  "web.website_order.resolve",
  "web.khao_sat_lien_he.withdraw_quote",
  // Staff tải CSV kết quả khảo sát của lớp (có họ tên học viên) — `.ai/PLAN-staff-ghi-hinh-khao-sat.md` C.
  "web.khao_sat.export_csv",
  // Chứng nhận hoàn thành — `.ai/DR-chung-nhan.md` §C.
  "web.chung_nhan.issue",
  "web.chung_nhan.revoke",
  // Mỗi lần học viên/staff lấy link tải file sách — `.ai/DR-thu-vien-tai-lieu.md` §6.
  "web.thu_vien.sach_tai",
  // Staff nhập bản ghi Zoom thành bài video nháp và đăng nó — `.ai/DC-thu-vien-pr7-video.md` H12.
  "web.thu_vien.video_nhap",
  "web.thu_vien.video_dang",
  // Staff thêm, sửa hoặc duyệt chương của bài video (chương AI chờ duyệt đi qua đây) — `.ai/DC-thu-vien-pr7-video.md` H10.
  "web.thu_vien.video_chuong",
  // Học viên gửi bài viết chờ duyệt — đếm giới hạn 10 lần/ngày, `.ai/DC-thu-vien-pr2-viet-duyet.md` H9.
  "web.thu_vien.bai_gui",
  // Duyệt, từ chối, gỡ, đổi cờ bài viết — `.ai/DC-thu-vien-pr2-viet-duyet.md` H13.
  "web.thu_vien.bai_duyet",
  "web.thu_vien.bai_tu_choi",
  "web.thu_vien.bai_go",
  "web.thu_vien.bai_doi_co",
  // Staff xoá bình luận của người khác — `.ai/DC-thu-vien-pr3-tuong-tac.md` B4. Không chép nội dung bình luận.
  "web.thu_vien.binh_luan_xoa",
  // Server website bán khoá rút ghi danh của đơn 0đ — `.ai/GUI-WEBSITE-dau-noi-don-da-thanh-toan.md` §7.
  "website.enrollment.withdraw",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * `resource_type` theo đúng cột "resource_type" của bảng §7.3 — cũng là tập
 * đóng, vì R-38 (§7.5) lọc quyền `finance_admin` bằng chính giá trị này
 * (`resource_type IN ('order','payment','payment_allocation','refund',
 * 'tuition_credit')`). Sai chính tả ở đây = rò rỉ hoặc mất quyền đọc.
 */
export const AUDIT_RESOURCE_TYPES = [
  "curriculum_version",
  "cohort",
  "cohort_session",
  "assignment_submission",
  "enrollment",
  "escalation_ticket",
  "zalo_staff_group",
  "website_order",
  "khao_sat_lien_he",
  "chung_nhan",
  "hoc_bu",
  "thu_vien_sach",
  "thu_vien_video",
  "thu_vien_bai",
  "thu_vien_binh_luan",
] as const;

export type AuditResourceType = (typeof AUDIT_RESOURCE_TYPES)[number];
