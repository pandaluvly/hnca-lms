/**
 * Heading icons across the HNCA web app — comprehensive discriminator spec.
 *
 * Requirements:
 * - One mapping table keyed by all 13 routes, listing heading text -> expected lucide class or null.
 * - Verify each Lucide icon class name by rendering the icon component.
 * - Route enumeration: read apps/web/app from disk recursively and assert equal to table keys.
 * - Exact mapping: every heading in every state looked up in table; must match class or null.
 * - Accessible name unchanged: getByRole('heading', { name: exact text }); icon aria-hidden, no title, no tabindex, no text-* color.
 * - Duplicate rejection: Địa điểm & Học liệu headings have no svg; their bodies contain MapPin / FileText.
 * - Hierarchy unchanged: ordered [level, text] matches baseline list (+ only the two new h1s).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import React, { Suspense } from "react";
import { renderToString } from "react-dom/server";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import {
  Bell,
  Calendar,
  ClipboardList,
  GraduationCap,
  ListTodo,
  LogIn,
  MessagesSquare,
  PlayCircle,
  Presentation,
  QrCode,
  ScrollText,
  ShieldCheck,
  User,
} from "lucide-react";
import { renderInShell, renderWithRouter } from "../test/kit.js";
import { quaKhu, tuongLai } from "../test/clock.js";

// Route components
import RootPage from "./page.js";
import LoginPage from "./dang-nhap/page.js";
import DangNhapLoiPage from "./dang-nhap/loi/page.js";
import { CheckInScreen } from "../components/checkin/CheckInScreen.js";
import MyCohortsPage from "./(shell)/lop-cua-toi/page.js";
import GiangVienPage from "./(shell)/giang-vien/page.js";
import GiangVienCohortsPage from "./(shell)/giang-vien/lop/page.js";
import BaiCanChamPage from "./(shell)/giang-vien/bai-can-cham/page.js";
import QuanTriPage from "./(shell)/quan-tri/page.js";
import QuanTriZaloPage from "./(shell)/quan-tri/zalo/page.js";
import QuanTriNhomZaloPage from "./(shell)/quan-tri/nhom-zalo/page.js";
import QuanTriUsageAgyPage from "./(shell)/quan-tri/usage-agy/page.js";
import QuanTriDonWebsitePage from "./(shell)/quan-tri/don-website/page.js";
import KhoaHocPage from "./(shell)/khoa-hoc/page.js";
import TaiLieuPage from "./(shell)/tai-lieu/page.js";
import TaiLieuBaiPage from "./(shell)/tai-lieu/[slug]/page.js";
import TaiLieuCuaToiPage from "./(shell)/tai-lieu/cua-toi/page.js";
import TaiLieuTacGiaPage from "./(shell)/tai-lieu/tac-gia/[id]/page.js";
import TaiLieuVietPage from "./(shell)/tai-lieu/viet/page.js";
import TaiLieuVietBaiPage from "./(shell)/tai-lieu/viet/[id]/page.js";
import { patchProseMirrorRangeRects } from "../components/course/tiptap-test-polyfill.js";
import GiangVienCohortPage from "./(shell)/giang-vien/[cohortId]/page.js";
import GiangVienSessionPage from "./(shell)/giang-vien/[cohortId]/buoi/[sessionId]/page.js";
import GiangVienCohortStudentsPage from "./(shell)/giang-vien/[cohortId]/hoc-vien/page.js";
import GiangVienStudentsPage from "./(shell)/giang-vien/hoc-vien/page.js";
import QuanTriCohortPage from "./(shell)/quan-tri/[cohortId]/page.js";
import QuanTriSessionPage from "./(shell)/quan-tri/[cohortId]/buoi/[sessionId]/page.js";
import QuanTriLopPage from "./(shell)/quan-tri/lop/page.js";
import QuanTriHocVienPage from "./(shell)/quan-tri/hoc-vien/page.js";
import QuanTriHocVienChuaCoLopPage from "./(shell)/quan-tri/hoc-vien/chua-co-lop/page.js";
import QuanTriGanLopPage from "./(shell)/quan-tri/hoc-vien/chua-co-lop/[userId]/page.js";
import QuanTriHeThongPage from "./(shell)/quan-tri/he-thong/page.js";
import CohortHomePage from "./(shell)/lop-cua-toi/[cohortId]/page.js";
import AssignmentsPage from "./(shell)/lop-cua-toi/[cohortId]/bai-tap/page.js";
import SchedulePage from "./(shell)/lop-cua-toi/[cohortId]/lich-hoc/page.js";
import SessionDetailPage from "./(shell)/lop-cua-toi/[cohortId]/buoi/[sessionId]/page.js";
import AssignmentSubmitPage from "./(shell)/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]/page.js";
import NotificationsPage from "./(shell)/thong-bao/page.js";
import ProfilePage from "./(shell)/ho-so/page.js";
import OAuthLoginPage from "./oauth/dang-nhap/page.js";
import OAuthConsentPage from "./oauth/dong-y/page.js";
import NopFilePage from "./nop-file/page.js";
import ChungNhanPage from "./chung-nhan/[ma]/page.js";
import { NoiDungChinhSach as ChinhSachQuyenRiengTuPage } from "./chinh-sach-quyen-rieng-tu/noi-dung.js";

// ── 1. MAPPING TABLE (EXHAUSTIVE OVER EVERY ROUTE ON DISK) ───────────────────────────

export const ROUTE_HEADING_ICONS: Record<string, Record<string, string | null>> = {
  "/": {},
  "/dang-nhap": {
    "Đăng nhập": "lucide-log-in",
  },
  "/dang-nhap/loi": {
    "Chưa đăng nhập được": null,
  },
  "/buoi/[sessionId]": {},
  "/check-in/[sessionId]": {
    "Check-in buổi học": "lucide-qr-code",
  },
  "/chung-nhan/[ma]": {
    // h1 chỉ cho trình đọc màn hình (`sr-only`); phần nhìn thấy là logo + thẻ kết quả có biểu tượng riêng.
    "Tra cứu chứng nhận": null,
  },
  "/huy-lien-ket-zalo": {
    "Huỷ liên kết Zalo": "lucide-link2-off",
  },
  "/quan-tri/zalo": {
    "Liên kết Zalo": null,
  },
  "/quan-tri/nhom-zalo": {
    "Nhóm Zalo": null,
  },
  "/quan-tri/usage-agy": {
    "Lượt dùng Bé Thông": null,
    "Số câu mỗi ngày": null,
  },
  "/quan-tri/don-website": {
    "Đơn website": null,
  },
  "/quan-tri/lop": {
    "Lớp": null,
  },
  "/quan-tri/hoc-vien": {
    "Học viên": null,
  },
  "/quan-tri/hoc-vien/chua-co-lop": {
    "Học viên chưa có lớp": null,
    "Chọn người để gán lớp": null,
  },
  "/quan-tri/hoc-vien/chua-co-lop/[userId]": {
    "Gán lớp": null,
    "Chọn lớp": null,
    "Sau khi gán": null,
  },
  "/quan-tri/he-thong": {
    "Hệ thống": null,
    "Khoá học và lớp": null,
    "Kiến thức chung (mọi khoá)": null,
  },
  "/lop-cua-toi": {
    "Lớp của tôi": null,
    "Lịch học bù": null,
    "Anh/chị Panda đã học xong 1 lớp.": null,
    "Lớp đã học": null,
  },
  "/khoa-hoc": {
    "Khoá học": null,
    "Khoá Nâng Cao": null,
  },
  "/tai-lieu": {
    "Tài liệu": null,
    "Viết đề bài trước khi giao AI": null,
  },
  "/tai-lieu/[slug]": {
    "File là sự thật, chat thì trôi": null,
    "Chuyện gì hay xảy ra": null,
    "Hỏi Bé Thông về bài này": null,
    "Bình luận (0)": null,
  },
  "/tai-lieu/tac-gia/[id]": {
    "Lê Hoàng Nam": null,
    "Bài đã đăng": null,
    "Viết đề bài trước khi giao AI": null,
  },
  "/tai-lieu/cua-toi": {
    "Bài của tôi": null,
    "Bài đang viết dở": null,
  },
  "/tai-lieu/viet": {
    "Viết bài mới": null,
    "Hỏi Bé Thông": null,
    "Kiểm theo quy chuẩn": null,
    "Sau khi gửi": null,
  },
  "/tai-lieu/viet/[id]": {
    "Sửa bài": null,
    "Mở đầu": null,
    "Hỏi Bé Thông": null,
    "Kiểm theo quy chuẩn": null,
    "Sau khi gửi": null,
  },
  "/giang-vien": {
    "Tổng quan": null,
    "Buổi dạy tiếp theo": null,
    "Cần xử lý": null,
    "Hỏi Bé Thông": null,
  },
  "/giang-vien/lop": {
    "Lớp tôi dạy": null,
  },
  "/giang-vien/bai-can-cham": {
    "Bài cần chấm": null,
  },
  "/giang-vien/bai-nop/[submissionId]": {
    "Bài tập 1": null,
  },
  "/quan-tri": {
    "Tổng quan": null,
    "Cần chú ý": null,
    "Buổi trong 7 ngày tới": null,
    "Điểm danh 7 ngày qua": null,
  },
  "/giang-vien/[cohortId]": {
    "Lớp K01 Chuyên sâu": null,
    "Đã diễn ra": null,
    "Tài liệu cho Bé Thông: riêng lớp này": null,
  },
  "/giang-vien/[cohortId]/buoi/[sessionId]": {
    "Bài 1": null,
    "Phòng học": null,
    "Nhân sự buổi": null,
    "Địa điểm": null,
    "Check-in": null,
    "Bài tập": null,
    "Ghi hình": null,
  },
  "/giang-vien/[cohortId]/hoc-vien": {
    "Học viên": null,
  },
  "/giang-vien/hoc-vien": {
    "Học viên": null,
  },
  "/quan-tri/[cohortId]": {
    "Lớp K01 Chuyên sâu": null,
    "Còn 1 việc trước khai giảng": null,
    "Đã diễn ra": null,
    "Nhân sự mặc định của lớp": null,
    "Nhân sự lớp": null,
    "Phân công riêng từng buổi": null,
    "Cài đặt lớp": null,
    "Tài liệu cho Bé Thông: riêng lớp này": null,
  },
  "/quan-tri/[cohortId]/buoi/[sessionId]": {
    "Bài 1": null,
    "Video cho học viên": null,
    "Điểm danh": null,
    "Phòng học": null,
    "Nhân sự buổi": null,
    "Địa điểm": null,
    "Check-in": null,
    "Bài tập": null,
    "Ghi hình": null,
  },
  "/lop-cua-toi/[cohortId]": {
    "HNCA Nâng Cao K01": null,
    "Buổi 1: Khởi động": null,
    "4/9 buổi": null,
    "Bé Thông": null,
    "Việc cần làm": null,
    "Sắp tới": null,
    "Lịch học của lớp": null,
    "Buổi đã học gần nhất": null,
    "Nội dung khoá học": null,
  },
  "/lop-cua-toi/[cohortId]/khao-sat": {
    "Góp ý cuối khoá": null,
  },
  "/lop-cua-toi/[cohortId]/bai-tap": {
    "Bài tập": null,
    "Bé Thông": null,
    "Cần làm": null,
    "Cần nộp lại": null,
    "Chờ phản hồi": null,
    "Đã hoàn thành": null,
    "Tiến độ khoá học": null,
    "Hạn nộp sắp tới": null,
  },
  "/lop-cua-toi/[cohortId]/lich-hoc": {
    "Lịch học": null,
    "Bài học": null,
    "Danh sách buổi học": null,
    "Nội dung khoá học": null,
    "Tiếp theo": null,
    "Sắp tới": null,
    "Đã học": null,
  },
  "/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]": {
    "Bài tập 1": null,
    "Yêu cầu": null,
    "Lịch sử nộp bài": null,
    "Nộp bài": null,
  },
  "/lop-cua-toi/[cohortId]/buoi/[sessionId]": {
    "Buổi 1: Khởi động": null,
    "Học trực tuyến và tại lớp": null,
    "Để hoàn thành buổi này": null,
    "Nội dung buổi": null,
    "Ghi hình và phụ đề": null,
    "Học liệu": null,
    "Video bài học": null,
    "Ghi hình buổi học": null,
    "Bài về nhà": null,
  },
  "/thong-bao": {
    "Thông báo": null,
    "Tất cả thông báo": null,
  },
  "/ho-so": {
    "Hồ sơ": null,
    "Thông tin cá nhân": null,
    "Zalo": null,
  },
  "/oauth/dang-nhap": {
    "Đăng nhập để kết nối trợ lý AI": "lucide-log-in",
  },
  "/oauth/dong-y": {
    "Cho phép kết nối": "lucide-shield-check",
  },
  "/nop-file": {
    "Nộp file bài tập": "lucide-upload",
  },
  "/chinh-sach-quyen-rieng-tu": {
    "Chính sách quyền riêng tư": null,
    "Tài khoản và hồ sơ": null,
    "Bài nộp và tệp": null,
    "Điểm danh": null,
    "Ghi hình buổi học và phụ đề": null,
    "Trợ lý Bé Thông": null,
    "AI đọc giúp giảng viên": null,
    "Thời gian lưu và quyền của anh/chị": null,
    "Liên hệ": null,
  },
};

// ── 2. FIXTURES & STUB HELPERS ─────────────────────────────────────────────

const TZ = "Asia/Ho_Chi_Minh";

const ME = {
  id: 1,
  email: "hocvien@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: null,
  roles: ["student", "trainer", "super_admin"],
};

patchProseMirrorRangeRects();

const BAI_CUA_TOI = {
  id: "21", slug: "bai-dang-viet-do", tieu_de: "Bài đang viết dở", phu_de: null, nhom: "lam-viec-voi-ai", trang_thai: "nhap", co_ban_sua: false,
  ly_do_tu_choi: null, ly_do_go: null, la_bai_doi: false, dang_luc: null, sua_luc: "2026-12-09T12:42:00.000Z", so_thich: 0, so_binh_luan: 0,
};

const THU_VIEN_BAI = {
  slug: "file-la-su-that", tieu_de: "File là sự thật, chat thì trôi", phu_de: "Ghi quyết định ra file.", nhom: "lam-viec-voi-ai", ghim: false, anh_bia_url: null,
  tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null }, dang_luc: "2026-11-27T17:30:00.000Z", so_thich: 0, so_binh_luan: 0,
};

function enrollmentFixture(deliveryMode: string = "live") {
  return {
    id: 1,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: 1,
      code: "K01",
      title: "HNCA Nâng Cao K01",
      status: "in_progress",
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: TZ,
      course: { id: 1, slug: "hnca", title: "HNCA" },
    },
    progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 4, assignments_passed: 3 },
  };
}

function sessionFixture(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    cohort: { id: 12, code: "K12", title: "HNCA Nâng Cao K12" },
    // Buổi "đang diễn ra" (bắt đầu 1 giờ trước, kết thúc 1 giờ nữa) — tính tương đối qua
    // `test/clock.ts` vì `end_time` được so với `now` (`resolveRecordingDisplay`,
    // `lib/session-media.ts`) để quyết định có hiện heading "Ghi hình buổi học" hay không.
    session_date: quaKhu(60),
    duration_minutes: 120,
    end_time: tuongLai(60),
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id, order_index: id, title: "Buổi 1: Khởi động", description: "Đề cương buổi học" },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: "123456",
    meeting_recording_id: null,
    recording_set_at: null,
    location: null,
    resources: [
      {
        id: 1,
        title: "Tài liệu buổi 1",
        resource_type: "document",
        file_size_bytes: 1024,
        download_url: "https://example.com/doc.pdf",
      },
    ],
    assignment: null,
    recording: null,
    video: null,
    ...over,
  };
}

function assignmentFixture(id: number, over: Record<string, unknown> = {}) {
  return {
    assignment_id: id,
    title: `Bài tập ${id}`,
    max_attempts: 3,
    cohort_id: 1,
    session_id: 1,
    deadline: "2026-09-20T17:00:00.000Z",
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 3,
    ...over,
  };
}

function staffCohortFixture() {
  return {
    id: "1",
    code: "K01",
    title: "Lớp K01 Chuyên sâu",
    status: "in_progress",
    start_date: "2026-09-14",
    end_date: null,
    timezone: TZ,
    capacity: 30,
    enrolled_count: 1,
    my_role: "trainer",
    delivery_mode: "live",
    self_paced_pace_days: null,
  };
}

function staffSessionFixture(id: number) {
  return {
    id,
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: false,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id, order_index: id, title: `Bài ${id}` },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://example.test/phong",
    meeting_passcode: "123456",
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
  };
}

function notificationFixture() {
  return {
    id: 1,
    type: "session_rescheduled",
    title: "Buổi học đã đổi lịch",
    body: "Một buổi học vừa được dời lịch.",
    data_json: {},
    created_at: "2026-09-14T12:00:00.000Z",
    read_at: null,
  };
}

function zaloLinkRequestFixture() {
  return {
    id: 1,
    zalo_user_id: "zalo-fixture-1",
    sdt_khai: "0912345678",
    created_at: "2026-09-22T12:00:00.000Z",
  };
}

interface StubOptions {
  /** Phản hồi của `GET /v1/cohorts/:id/san-sang-khai-giang`; mặc định lớp đã bắt đầu nên khung ẩn. */
  sanSang?: unknown;
  enrollments?: unknown[];
  sessions?: unknown[];
  sessionDetail?: unknown;
  assignments?: unknown[];
  staffCohorts?: unknown[];
  staffCohortSessions?: unknown[];
  staffCohortProgress?: unknown;
  notifications?: unknown[];
  zaloLinkRequests?: unknown[];
  zaloStaffGroups?: unknown[];
  agyUsage?: unknown;
  websiteOrders?: unknown[];
  hocBu?: unknown[];
  learnersWithoutClass?: unknown[];
  checkInHandler?: () => Promise<Response>;
}

const videoCatDangTim = {
  trang_thai: "dang_tim", so_doan_ghi: null, thoi_luong_dau_giay: null, thoi_luong_cuoi_giay: null,
  de_xuat: { dau_giay: null, cuoi_giay: null, chac_chan_dau: null, chac_chan_cuoi: null, cau_dau: null, cau_cuoi: null },
  ly_do: [], duyet: { dau_giay: null, cuoi_giay: null, tu_dong: false, duyet_qua: null, duyet_luc: null },
  mo_luc: null, last_error_code: null, attempts: 0, khung_da_cat: [],
  nghe_thu: { dau_url: null, cuoi_url: null, expires_at: "2026-09-14T12:05:00.000Z" },
};

function stubNet(opts: StubOptions = {}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    if (url.includes("/check-in") && opts.checkInHandler) {
      return opts.checkInHandler();
    }
    if (url === "/v1/me" || url === "/api/me") {
      return json({ success: true, data: ME });
    }
    if (url === "/v1/thu-vien/cua-toi") {
      return json({ success: true, data: [BAI_CUA_TOI] });
    }
    if (url === "/v1/thu-vien/bai/21/ban-cua-toi") {
      return json({ success: true, data: { ...BAI_CUA_TOI, noi_dung_md: "## Mở đầu\n\nĐoạn một.", goi_y_hoi_be_thong: null, ban_sua: null, anh: [], anh_bia: null } });
    }
    if (url === "/v1/thu-vien/tac-gia/5") {
      return json({ success: true, next_cursor: null, data: { tac_gia: { id: "5", ho_ten: "Lê Hoàng Nam", avatar_url: null, gioi_thieu_ngan: "Dạy lớp Cơ bản." }, so_nguoi_theo_doi: 86, da_theo_doi: false, bai: [{ ...THU_VIEN_BAI, slug: "viet-de-bai", tieu_de: "Viết đề bài trước khi giao AI" }] } });
    }
    if (url.startsWith("/v1/thu-vien/bai/") && url.includes("/binh-luan")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (url.startsWith("/v1/thu-vien/bai/")) {
      return json({ success: true, data: { ...THU_VIEN_BAI, tac_gia: { ...THU_VIEN_BAI.tac_gia, da_theo_doi: false }, id: "11", da_thich: false, anh: [], noi_dung_md: "## Chuyện gì hay xảy ra\n\nĐoạn một." } });
    }
    if (url.startsWith("/v1/thu-vien/bai")) {
      return json({ success: true, next_cursor: null, data: [{ ...THU_VIEN_BAI, slug: "viet-de-bai", tieu_de: "Viết đề bài trước khi giao AI", ghim: true }] });
    }
    if (url === "/v1/catalog/courses") {
      return json({ success: true, data: [{ id: 2, title: "Khoá Nâng Cao", description: null, my_cohort_id: null, cohorts: [] }] });
    }
    if (url === "/v1/admin/overview") {
      return json({
        success: true,
        data: {
          generated_at: "2026-10-02T00:00:00.000Z",
          running_cohorts: [],
          upcoming_sessions: [],
          recent_attendance: [],
          attention: {
            sessions_missing_venue: [], open_sessions_without_deadline: [],
            learners_without_class: { count: 0, sample: [] }, cohorts_without_documents: [],
          },
        },
      });
    }
    if (url.startsWith("/v1/admin/learners-without-class")) {
      return json({
        success: true,
        next_cursor: null,
        data: opts.learnersWithoutClass ?? [{ user_id: "7", ho_ten: "Nguyễn Văn An", email: "an@example.test", sdt: null, last_enrollment: null }],
      });
    }
    if (url.startsWith("/v1/me/enrollments") || url.startsWith("/api/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: opts.enrollments ?? [enrollmentFixture()] });
    }
    // Thẻ Video cho học viên: đang tìm mốc (chỉ có h2; trạng thái chờ duyệt thêm h3 hai khối mốc — ngoài phạm vi test này).
    if (url.endsWith("/video-cat")) return json({ success: true, data: videoCatDangTim });
    // Thẻ Điểm danh của trang buổi quản trị: để ở trạng thái đang tải (chỉ có h2), vì khi có bảng thì thêm các h3 mục con — ngoài phạm vi test này.
    if (/\/v1\/cohort-sessions\/\d+\/diem-danh$/.test(url)) return new Promise<Response>(() => {});
    if (url.endsWith("/san-sang-khai-giang")) {
      return json({ success: true, data: opts.sanSang ?? { da_bat_dau: true, muc: [] } });
    }
    if (url.endsWith("/hoc-bu")) return json({ success: true, data: opts.hocBu ?? [] });
    if (url.includes("/sessions") && url.includes("/staff")) {
      return json({ success: true, next_cursor: null, data: opts.staffCohortSessions ?? [staffSessionFixture(1)] });
    }
    if (url.includes("/staff/cohorts/") && url.endsWith("/progress")) {
      return json({ success: true, data: opts.staffCohortProgress ?? { pending_review_count: 0, students_missing_count: 0, assignments: [], students: [] } });
    }
    if (url.includes("/sessions") && !url.includes("/cohort-sessions/")) {
      return json({ success: true, next_cursor: null, data: opts.sessions ?? [sessionFixture(1)] });
    }
    if (url.includes("/cohort-sessions/")) {
      return json({ success: true, data: opts.sessionDetail ?? sessionFixture(1) });
    }
    if (url.includes("/draft")) {
      return json({ success: true, data: null });
    }
    if (url.includes("/submissions")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (url.includes("/assignments")) {
      return json({ success: true, next_cursor: null, data: opts.assignments ?? [assignmentFixture(1)] });
    }
    if (url.includes("/staff/cohorts")) {
      return json({ success: true, next_cursor: null, data: opts.staffCohorts ?? [staffCohortFixture()] });
    }
    if (url.includes("/notifications")) {
      return json({ success: true, next_cursor: null, unread_count: 0, data: opts.notifications ?? [notificationFixture()] });
    }
    if (url.includes("/admin/zalo-link-requests")) {
      return json({ success: true, next_cursor: null, data: opts.zaloLinkRequests ?? [] });
    }
    if (url.includes("/admin/agy-usage")) {
      return json({ success: true, data: opts.agyUsage ?? { daily_cap: 1000, days: [] } });
    }
    if (url.startsWith("/v1/admin/website-orders?")) {
      return json({ success: true, next_cursor: null, data: opts.websiteOrders ?? [] });
    }
    if (url.includes("/admin/zalo-staff-groups")) {
      return json({ success: true, data: opts.zaloStaffGroups ?? [] });
    }
    // `/v1/me/zalo-link` khớp nhánh mặc định bên dưới: `{success:true, data:null}` — đúng shape
    // `myZaloLinkResponseSchema` cho "chưa liên kết", không cần nhánh riêng.
    return json({ success: true, data: null });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

// ── 3. ASSERTION HELPERS ───────────────────────────────────────────────────

function verifyHeadings(route: string) {
  const routeMap = ROUTE_HEADING_ICONS[route];
  assert.ok(routeMap !== undefined, `Route "${route}" must be present in ROUTE_HEADING_ICONS`);

  const headings = screen.queryAllByRole("heading");
  for (const h of headings) {
    const titleText = h.textContent?.trim() || "";
    const expectedIconClass = routeMap[titleText];
    if (expectedIconClass === undefined) {
      assert.fail(`Unlisted heading "${titleText}" found on route "${route}"`);
    }

    const svgs = h.querySelectorAll("svg");
    if (expectedIconClass === null) {
      assert.equal(
        svgs.length,
        0,
        `Heading "${titleText}" on route "${route}" must not contain svg, found ${svgs.length}`,
      );
    } else {
      assert.equal(
        svgs.length,
        1,
        `Heading "${titleText}" on route "${route}" must contain exactly 1 svg, found ${svgs.length}`,
      );
      const svg = svgs[0];
      assert.ok(svg !== undefined, `Heading "${titleText}" icon SVG must be defined`);
      assert.ok(
        svg.classList.contains(expectedIconClass),
        `Heading "${titleText}" icon must have class "${expectedIconClass}", got "${[...svg.classList].join(" ")}"`,
      );
      assert.ok(
        svg.classList.contains("lucide"),
        `Heading "${titleText}" icon must have class "lucide"`,
      );
      assert.equal(
        svg.getAttribute("aria-hidden"),
        "true",
        `Heading "${titleText}" icon must have aria-hidden="true"`,
      );
      assert.equal(
        svg.querySelectorAll("title").length,
        0,
        `Heading "${titleText}" icon must not have <title>`,
      );
      assert.equal(
        svg.getAttribute("tabindex"),
        null,
        `Heading "${titleText}" icon must not have tabindex`,
      );

      const classTokens = (svg.getAttribute("class") || "").split(/\s+/);
      const textColorTokens = classTokens.filter((c) => c.startsWith("text-"));
      assert.deepEqual(
        textColorTokens,
        [],
        `Heading "${titleText}" icon must not contain text-* color classes, got: ${textColorTokens.join(", ")}`,
      );
    }
  }
}

function assertHeadingHierarchy(expectedHierarchy: [number, string][]) {
  const headings = screen.queryAllByRole("heading");
  const actualHierarchy: [number, string][] = headings.map((h) => [
    Number(h.tagName.toLowerCase().replace("h", "")),
    h.textContent?.trim() || "",
  ]);
  assert.deepEqual(actualHierarchy, expectedHierarchy);
}

function assertAccessibleNames(headingTexts: string[]) {
  for (const text of headingTexts) {
    const heading = screen.getByRole("heading", { name: text });
    assert.ok(heading !== undefined && heading !== null, `Heading with accessible name "${text}" must exist`);
  }
}

// ── 4. VERIFICATION TESTS ──────────────────────────────────────────────────

test("lucide-react class name verification: icons render canonical class names without data-lucide", () => {
  const iconCases: [React.ComponentType, string][] = [
    [LogIn, "lucide-log-in"],
    [QrCode, "lucide-qr-code"],
    [GraduationCap, "lucide-graduation-cap"],
    [Presentation, "lucide-presentation"],
    [ShieldCheck, "lucide-shield-check"],
    [MessagesSquare, "lucide-messages-square"],
    [ClipboardList, "lucide-clipboard-list"],
    [Calendar, "lucide-calendar"],
    [Bell, "lucide-bell"],
    [User, "lucide-user"],
    [ListTodo, "lucide-list-todo"],
    [ScrollText, "lucide-scroll-text"],
    [PlayCircle, "lucide-circle-play"], // Canonical alias name in lucide-react 0.460
  ];

  for (const [Comp, expectedClass] of iconCases) {
    const html = renderToString(React.createElement(Comp));
    assert.match(html, new RegExp(`class="[^"]*lucide ${expectedClass}[^"]*"`));
    assert.doesNotMatch(html, /data-lucide/);
  }
});

test("route-enumeration: read apps/web/app recursively and assert set equals 47 keys of ROUTE_HEADING_ICONS", () => {
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)));

  function walk(dir: string): string[] {
    const routes: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        routes.push(...walk(full));
      } else if (e.isFile() && e.name === "page.tsx") {
        // Route group `(shell)` không có mặt trong URL.
        const rel = relative(appDir, full).split(sep).filter((segment) => !/^\(.*\)$/.test(segment)).join("/");
        routes.push(rel === "page.tsx" ? "/" : "/" + dirname(rel));
      }
    }
    return routes;
  }

  const diskRoutes = walk(appDir).sort();
  const tableKeys = Object.keys(ROUTE_HEADING_ICONS).sort();

  assert.equal(diskRoutes.length, 47, `Expected 47 routes from disk, found ${diskRoutes.length}`);
  assert.deepEqual(diskRoutes, tableKeys);
});

test("route: /khoa-hoc renders h1 'Khoá học' and course h2 without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<KhoaHocPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Khoá Nâng Cao")));
    verifyHeadings("/khoa-hoc");
    assertHeadingHierarchy([[1, "Khoá học"], [2, "Khoá Nâng Cao"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /tai-lieu renders h1 'Tài liệu' and the post title h2 without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<TaiLieuPage />, "/tai-lieu", "");
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Viết đề bài trước khi giao AI" })));
    verifyHeadings("/tai-lieu");
    assertHeadingHierarchy([[1, "Tài liệu"], [2, "Viết đề bài trước khi giao AI"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /tai-lieu/[slug] renders h1 with the post title and its markdown h2 without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<TaiLieuBaiPage params={Promise.resolve({ slug: "file-la-su-that" })} />, "/tai-lieu/file-la-su-that");
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "File là sự thật, chat thì trôi" })));
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Bình luận (0)" })));
    verifyHeadings("/tai-lieu/[slug]");
    assertHeadingHierarchy([[1, "File là sự thật, chat thì trôi"], [2, "Chuyện gì hay xảy ra"], [2, "Hỏi Bé Thông về bài này"], [2, "Bình luận (0)"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /tai-lieu/tac-gia/[id] renders h1 with the author name, h2 'Bài đã đăng' and each post title without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<TaiLieuTacGiaPage params={Promise.resolve({ id: "5" })} />, "/tai-lieu/tac-gia/5");
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Viết đề bài trước khi giao AI" })));
    verifyHeadings("/tai-lieu/tac-gia/[id]");
    assertHeadingHierarchy([[1, "Lê Hoàng Nam"], [2, "Bài đã đăng"], [2, "Viết đề bài trước khi giao AI"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /tai-lieu/cua-toi renders h1 'Bài của tôi' and each article title as h2 without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<TaiLieuCuaToiPage />, "/tai-lieu/cua-toi", "");
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Bài đang viết dở" })));
    verifyHeadings("/tai-lieu/cua-toi");
    assertHeadingHierarchy([[1, "Bài của tôi"], [2, "Bài đang viết dở"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /tai-lieu/viet renders a visually hidden h1 and the side-panel h2 without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<TaiLieuVietPage />, "/tai-lieu/viet");
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Viết bài mới" })));
    verifyHeadings("/tai-lieu/viet");
    assertHeadingHierarchy([[1, "Viết bài mới"], [2, "Hỏi Bé Thông"], [2, "Kiểm theo quy chuẩn"], [2, "Sau khi gửi"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /tai-lieu/viet/[id] renders a visually hidden h1 and the side-panel h2 without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<TaiLieuVietBaiPage params={Promise.resolve({ id: "21" })} />, "/tai-lieu/viet/21");
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Sửa bài" })));
    verifyHeadings("/tai-lieu/viet/[id]");
    assertHeadingHierarchy([[1, "Sửa bài"], [2, "Mở đầu"], [2, "Hỏi Bé Thông"], [2, "Kiểm theo quy chuẩn"], [2, "Sau khi gửi"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/usage-agy renders h1 'Lượt dùng Bé Thông' without an icon", async () => {
  const restore = stubNet({ agyUsage: { daily_cap: 1000, days: [{ ngay: "2026-09-29", so_cau: 5 }] } });
  try {
    await act(async () => {
      renderInShell(<QuanTriUsageAgyPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("29/09/2026")));
    verifyHeadings("/quan-tri/usage-agy");
    assertAccessibleNames(["Lượt dùng Bé Thông"]);
    assertHeadingHierarchy([[1, "Lượt dùng Bé Thông"], [2, "Số câu mỗi ngày"]]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: / ───────────────────────────────────────────────────────────────

test("route: / (root redirect) renders no semantic headings", async () => {
  const restore = stubNet({ enrollments: [] });
  try {
    await act(async () => {
      renderWithRouter(<RootPage />);
    });
    verifyHeadings("/");
    assertHeadingHierarchy([]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /dang-nhap ──────────────────────────────────────────────────────

test("route: /dang-nhap renders h1 'Đăng nhập' with lucide-log-in", async () => {
  await act(async () => {
    renderWithRouter(<LoginPage />);
  });
  try {
    verifyHeadings("/dang-nhap");
    assertAccessibleNames(["Đăng nhập"]);
    assertHeadingHierarchy([[1, "Đăng nhập"]]);
  } finally {
    cleanup();
  }
});

test("route: /dang-nhap/loi renders h1 'Chưa đăng nhập được' without an icon", async () => {
  const page = await DangNhapLoiPage({ searchParams: Promise.resolve({ error: "state_mismatch" }) });
  await act(async () => {
    renderWithRouter(page);
  });
  try {
    verifyHeadings("/dang-nhap/loi");
    assertAccessibleNames(["Chưa đăng nhập được"]);
    assertHeadingHierarchy([[1, "Chưa đăng nhập được"]]);
  } finally {
    cleanup();
  }
});

test("route: /oauth/dang-nhap renders h1 'Đăng nhập để kết nối trợ lý AI' with lucide-log-in", async () => {
  window.history.pushState(null, "", "/oauth/dang-nhap?client_id=abc&exp=1&sig=xyz");
  await act(async () => {
    renderWithRouter(<OAuthLoginPage />);
  });
  try {
    await screen.findByRole("button", { name: /Đăng nhập bằng Google/ });
    verifyHeadings("/oauth/dang-nhap");
    assertAccessibleNames(["Đăng nhập để kết nối trợ lý AI"]);
    assertHeadingHierarchy([[1, "Đăng nhập để kết nối trợ lý AI"]]);
  } finally {
    cleanup();
  }
});

test("route: /oauth/dong-y renders h1 'Cho phép kết nối' with lucide-shield-check", async () => {
  window.history.pushState(
    null,
    "",
    "/oauth/dong-y?client_id=abc&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&scope=openid&exp=1&sig=xyz",
  );
  const restore = stubNet();
  try {
    await act(async () => {
      renderWithRouter(<OAuthConsentPage />);
    });
    await screen.findByRole("button", { name: "Đồng ý" });
    verifyHeadings("/oauth/dong-y");
    assertAccessibleNames(["Cho phép kết nối"]);
    assertHeadingHierarchy([[1, "Cho phép kết nối"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /nop-file renders h1 'Nộp file bài tập' with lucide-upload", async () => {
  window.history.pushState(null, "", `/nop-file?t=${"A".repeat(43)}`);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: {
          assignment: { id: "7", title: "Bài tập tuần 1" },
          cohort: { id: "3", code: "K01", title: "Lớp K01" },
          expires_at: "2099-01-01T00:30:00.000Z",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  try {
    await act(async () => {
      renderWithRouter(<NopFilePage />);
    });
    await screen.findByRole("button", { name: "Tải lên" });
    verifyHeadings("/nop-file");
    assertAccessibleNames(["Nộp file bài tập"]);
    assertHeadingHierarchy([[1, "Nộp file bài tập"]]);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup();
  }
});

test("route: /chung-nhan/[ma] renders h1 'Tra cứu chứng nhận' without icon", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: false, error: { code: "NOT_FOUND", message: "x" } }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    await act(async () => {
      renderWithRouter(<ChungNhanPage params={Promise.resolve({ ma: "ZZZZ-ZZZZ-ZZZZ" })} />);
    });
    await screen.findByText("Không tìm thấy chứng nhận");
    verifyHeadings("/chung-nhan/[ma]");
    assertAccessibleNames(["Tra cứu chứng nhận"]);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup();
  }
});

test("route: /chinh-sach-quyen-rieng-tu renders h1 'Chính sách quyền riêng tư' without icon", async () => {
  await act(async () => {
    renderWithRouter(<ChinhSachQuyenRiengTuPage />);
  });
  try {
    verifyHeadings("/chinh-sach-quyen-rieng-tu");
    assertHeadingHierarchy([
      [1, "Chính sách quyền riêng tư"],
      [2, "Tài khoản và hồ sơ"],
      [2, "Bài nộp và tệp"],
      [2, "Điểm danh"],
      [2, "Ghi hình buổi học và phụ đề"],
      [2, "Trợ lý Bé Thông"],
      [2, "AI đọc giúp giảng viên"],
      [2, "Thời gian lưu và quyền của anh/chị"],
      [2, "Liên hệ"],
    ]);
  } finally {
    cleanup();
  }
});

// ── Route: /check-in/[sessionId] (4 states) ────────────────────────────────

test("route: /check-in/[sessionId] in loading state renders h1 'Check-in buổi học' with lucide-qr-code", async () => {
  window.history.pushState(null, "", "/check-in/1?t=valid_token");
  let resolveCheckIn!: (res: Response) => void;
  const restore = stubNet({
    checkInHandler: () =>
      new Promise<Response>((res) => {
        resolveCheckIn = res;
      }),
  });
  try {
    renderWithRouter(<CheckInScreen sessionId={1} />);
    verifyHeadings("/check-in/[sessionId]");
    assertAccessibleNames(["Check-in buổi học"]);
    assertHeadingHierarchy([[1, "Check-in buổi học"]]);
  } finally {
    resolveCheckIn(new Response(JSON.stringify({ success: true, data: { status: "present", checked_in_at: "2026-09-14T13:00:00.000Z" } })));
    restore();
    cleanup();
  }
});

test("route: /check-in/[sessionId] in missing-token state renders h1 'Check-in buổi học' with lucide-qr-code", async () => {
  window.history.pushState(null, "", "/check-in/1");
  const restore = stubNet();
  try {
    renderWithRouter(<CheckInScreen sessionId={1} />);
    await waitFor(() => assert.ok(screen.getByText("Không tìm thấy mã check-in")));
    verifyHeadings("/check-in/[sessionId]");
    assertAccessibleNames(["Check-in buổi học"]);
    assertHeadingHierarchy([[1, "Check-in buổi học"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /check-in/[sessionId] in error state renders h1 'Check-in buổi học' with lucide-qr-code", async () => {
  window.history.pushState(null, "", "/check-in/1?t=expired_token");
  const restore = stubNet({
    checkInHandler: async () =>
      new Response(JSON.stringify({ success: false, error: { code: "INVALID_CHECKIN_CODE", message: "Hết hạn" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
  });
  try {
    renderWithRouter(<CheckInScreen sessionId={1} />);
    await waitFor(() => assert.ok(screen.getByText("Mã check-in đã hết hạn")));
    verifyHeadings("/check-in/[sessionId]");
    assertAccessibleNames(["Check-in buổi học"]);
    assertHeadingHierarchy([[1, "Check-in buổi học"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /check-in/[sessionId] in success state renders h1 'Check-in buổi học' with lucide-qr-code", async () => {
  window.history.pushState(null, "", "/check-in/1?t=ok_token");
  const restore = stubNet({
    checkInHandler: async () =>
      new Response(JSON.stringify({ success: true, data: { status: "present", checked_in_at: "2026-09-14T13:00:00.000Z" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  });
  try {
    renderWithRouter(<CheckInScreen sessionId={1} />);
    await waitFor(() => assert.ok(screen.getByText("Check-in thành công")));
    verifyHeadings("/check-in/[sessionId]");
    assertAccessibleNames(["Check-in buổi học"]);
    assertHeadingHierarchy([[1, "Check-in buổi học"]]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /lop-cua-toi ────────────────────────────────────────────────────

test("route: /lop-cua-toi renders h1 'Lớp của tôi' without icon", async () => {
  const restore = stubNet({ enrollments: [enrollmentFixture()] });
  try {
    await act(async () => {
      renderInShell(<MyCohortsPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("HNCA Nâng Cao K01")));
    verifyHeadings("/lop-cua-toi");
    assertAccessibleNames(["Lớp của tôi"]);
    assertHeadingHierarchy([[1, "Lớp của tôi"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /lop-cua-toi (chỉ còn lớp đã học + buổi bù) renders h2 'Lịch học bù', thẻ 'đã học xong' và 'Lớp đã học' without icons", async () => {
  const restore = stubNet({
    enrollments: [{ ...enrollmentFixture(), cohort: { ...enrollmentFixture().cohort, status: "completed" } }],
    hocBu: [
      {
        id: "7",
        buoi_goc: { so_thu_tu: 1, ten_buoi: "Khởi động" },
        buoi_bu: { id: 901, session_date: tuongLai(24 * 60 - 120), duration_minutes: 120, end_time: tuongLai(24 * 60), timezone: TZ },
      },
    ],
  });
  try {
    await act(async () => {
      renderInShell(<MyCohortsPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Lớp đã học")));
    verifyHeadings("/lop-cua-toi");
    assertAccessibleNames(["Lớp của tôi", "Lịch học bù", "Anh/chị Panda đã học xong 1 lớp.", "Lớp đã học"]);
    assertHeadingHierarchy([
      [1, "Lớp của tôi"],
      [2, "Lịch học bù"],
      [2, "Anh/chị Panda đã học xong 1 lớp."],
      [2, "Lớp đã học"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Routes: Staff lists (/giang-vien, /quan-tri) ───────────────────────────

test("route: /giang-vien renders Home heading without an icon", async () => {
  const restore = stubNet({ staffCohorts: [staffCohortFixture()] });
  try {
    await act(async () => {
      renderInShell(<GiangVienPage />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Tổng quan" })));
    verifyHeadings("/giang-vien");
    assertAccessibleNames(["Tổng quan"]);
    assertHeadingHierarchy([[1, "Tổng quan"], [2, "Buổi dạy tiếp theo"], [2, "Cần xử lý"], [2, "Hỏi Bé Thông"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /giang-vien/lop renders list heading without an icon", async () => {
  const restore = stubNet({ staffCohorts: [staffCohortFixture()] });
  try {
    await act(async () => {
      renderInShell(<GiangVienCohortsPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/Lớp K01 Chuyên sâu/)));
    verifyHeadings("/giang-vien/lop");
    assertAccessibleNames(["Lớp tôi dạy"]);
    assertHeadingHierarchy([[1, "Lớp tôi dạy"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /giang-vien/bai-can-cham renders its heading without an icon", async () => {
  const restore = stubNet({ staffCohorts: [staffCohortFixture()] });
  try {
    await act(async () => {
      renderInShell(<BaiCanChamPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Không có bài nào cần chấm.")));
    verifyHeadings("/giang-vien/bai-can-cham");
    assertAccessibleNames(["Bài cần chấm"]);
    assertHeadingHierarchy([[1, "Bài cần chấm"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri renders overview h1 and h2 headings without icons", async () => {
  const restore = stubNet({ staffCohorts: [staffCohortFixture()] });
  try {
    await act(async () => {
      renderInShell(<QuanTriPage />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Buổi trong 7 ngày tới" })));
    verifyHeadings("/quan-tri");
    assertAccessibleNames(["Tổng quan", "Cần chú ý", "Buổi trong 7 ngày tới", "Điểm danh 7 ngày qua"]);
    assertHeadingHierarchy([[1, "Tổng quan"], [2, "Cần chú ý"], [2, "Buổi trong 7 ngày tới"], [2, "Điểm danh 7 ngày qua"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/zalo renders h1 'Liên kết Zalo' without an icon", async () => {
  const restore = stubNet({ zaloLinkRequests: [zaloLinkRequestFixture()] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-fixture-1/)));
    verifyHeadings("/quan-tri/zalo");
    assertAccessibleNames(["Liên kết Zalo"]);
    assertHeadingHierarchy([[1, "Liên kết Zalo"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/nhom-zalo renders h1 'Nhóm Zalo' without an icon", async () => {
  const restore = stubNet({ zaloStaffGroups: [{ chat_id: "zalo-heading-fixture", last_seen: "2026-09-26T00:00:00.000Z", recent_sender_names: [], status: "unassigned" }] });
  try {
    await act(async () => {
      renderInShell(<QuanTriNhomZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-hea/)));
    verifyHeadings("/quan-tri/nhom-zalo");
    assertAccessibleNames(["Nhóm Zalo"]);
    assertHeadingHierarchy([[1, "Nhóm Zalo"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/don-website renders h1 'Đơn website' without an icon", async () => {
  const restore = stubNet({ websiteOrders: [] });
  try {
    await act(async () => {
      renderInShell(<QuanTriDonWebsitePage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Không có đơn nào cần xử lý.")));
    verifyHeadings("/quan-tri/don-website");
    assertAccessibleNames(["Đơn website"]);
    assertHeadingHierarchy([[1, "Đơn website"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/lop renders h1 'Lớp' without an icon", async () => {
  const restore = stubNet({ staffCohorts: [staffCohortFixture()] });
  try {
    await act(async () => {
      renderInShell(<QuanTriLopPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/Lớp K01 Chuyên sâu/)));
    verifyHeadings("/quan-tri/lop");
    assertHeadingHierarchy([[1, "Lớp"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/hoc-vien renders h1 'Học viên' without an icon", async () => {
  const restore = stubNet({});
  try {
    await act(async () => {
      renderInShell(<QuanTriHocVienPage />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học viên" })));
    verifyHeadings("/quan-tri/hoc-vien");
    assertHeadingHierarchy([[1, "Học viên"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/he-thong renders h1 'Hệ thống' and its two moved cards without icons", async () => {
  const restore = stubNet({});
  try {
    await act(async () => {
      renderInShell(<QuanTriHeThongPage />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Kiến thức chung (mọi khoá)" })));
    verifyHeadings("/quan-tri/he-thong");
    assertHeadingHierarchy([[1, "Hệ thống"], [2, "Khoá học và lớp"], [2, "Kiến thức chung (mọi khoá)"]]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Routes: Staff dynamic cohort sessions ──────────────────────────────────

test("route: /giang-vien/[cohortId] renders h1 with entity name and no icon", async () => {
  const restore = stubNet({
    staffCohorts: [staffCohortFixture()],
    staffCohortSessions: [staffSessionFixture(1)],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <GiangVienCohortPage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText(/Lớp K01 Chuyên sâu/)));
    verifyHeadings("/giang-vien/[cohortId]");
    assertAccessibleNames(["Lớp K01 Chuyên sâu"]);
    assertHeadingHierarchy([[1, "Lớp K01 Chuyên sâu"], [2, "Đã diễn ra"]]);
    await act(async () => { screen.getByRole("tab", { name: "Tài liệu Bé Thông" }).click(); });
    assertHeadingHierarchy([[1, "Lớp K01 Chuyên sâu"], [2, "Tài liệu cho Bé Thông: riêng lớp này"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: trang buổi staff (/giang-vien và /quan-tri) có h1 tên buổi, h2 mỗi thẻ, không icon", async () => {
  // Buổi chưa kết thúc: có đủ sáu thẻ (đã kết thúc thì thẻ Check-in ẩn).
  const restore = stubNet({
    staffCohorts: [staffCohortFixture()],
    staffCohortSessions: [{ ...staffSessionFixture(1), session_date: "2999-01-01T13:00:00.000Z", end_time: "2999-01-01T15:00:00.000Z" }],
  });
  const the = [[2, "Phòng học"], [2, "Nhân sự buổi"], [2, "Địa điểm"], [2, "Check-in"], [2, "Bài tập"], [2, "Ghi hình"]] as [number, string][];
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <GiangVienSessionPage params={Promise.resolve({ cohortId: "1", sessionId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Bài 1" })));
    verifyHeadings("/giang-vien/[cohortId]/buoi/[sessionId]");
    assertHeadingHierarchy([[1, "Bài 1"], ...the]);
    cleanup();
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <QuanTriSessionPage params={Promise.resolve({ cohortId: "1", sessionId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Bài 1" })));
    verifyHeadings("/quan-tri/[cohortId]/buoi/[sessionId]");
    assertHeadingHierarchy([[1, "Bài 1"], [2, "Video cho học viên"], [2, "Điểm danh"], ...the]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: staff học viên pages render an h1 without an icon", async () => {
  const restore = stubNet({
    staffCohorts: [staffCohortFixture()],
    staffCohortProgress: { pending_review_count: 0, students_missing_count: 0, assignments: [], students: [] },
  });
  try {
    await act(async () => {
      renderInShell(<GiangVienStudentsPage />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học viên" })));
    verifyHeadings("/giang-vien/hoc-vien");
    cleanup();
    await act(async () => {
      renderInShell(<Suspense fallback={null}><GiangVienCohortStudentsPage params={Promise.resolve({ cohortId: "1" })} /></Suspense>);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học viên" })));
    verifyHeadings("/giang-vien/[cohortId]/hoc-vien");
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/hoc-vien/chua-co-lop renders h1 'Học viên chưa có lớp' without an icon", async () => {
  const restore = stubNet({});
  try {
    await act(async () => {
      renderInShell(<QuanTriHocVienChuaCoLopPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Nguyễn Văn An")));
    verifyHeadings("/quan-tri/hoc-vien/chua-co-lop");
    assertHeadingHierarchy([[1, "Học viên chưa có lớp"], [2, "Chọn người để gán lớp"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/hoc-vien/chua-co-lop/[userId] renders h1 'Gán lớp' without an icon", async () => {
  const restore = stubNet({});
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <QuanTriGanLopPage params={Promise.resolve({ userId: "7" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText(/Nguyễn Văn An · an@example.test/)));
    verifyHeadings("/quan-tri/hoc-vien/chua-co-lop/[userId]");
    assertHeadingHierarchy([[1, "Gán lớp"], [2, "Chọn lớp"], [2, "Sau khi gán"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /quan-tri/[cohortId] renders h1 with entity name and no icon", async () => {
  const restore = stubNet({
    staffCohorts: [staffCohortFixture()],
    staffCohortSessions: [staffSessionFixture(1)],
    sanSang: {
      da_bat_dau: false,
      muc: [
        { ma: "mo_ghi_danh", trang_thai: "dat" },
        { ma: "lich_buoi", trang_thai: "dat" },
        { ma: "giang_vien", trang_thai: "dat" },
        { ma: "phu_trach_buoi", trang_thai: "dat" },
        { ma: "zoom", trang_thai: "dat" },
        { ma: "nhom_zalo", trang_thai: "thieu" },
        { ma: "bai_tap", trang_thai: "dat" },
        { ma: "khao_sat", trang_thai: "dat" },
        { ma: "tai_lieu_tro_ly", trang_thai: "luu_y" },
      ],
    },
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <QuanTriCohortPage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText(/Lớp K01 Chuyên sâu/)));
    verifyHeadings("/quan-tri/[cohortId]");
    assertAccessibleNames(["Lớp K01 Chuyên sâu"]);
    assertHeadingHierarchy([[1, "Lớp K01 Chuyên sâu"], [2, "Còn 1 việc trước khai giảng"], [2, "Đã diễn ra"]]);
    await act(async () => { screen.getByRole("tab", { name: "Nhân sự" }).click(); });
    assertHeadingHierarchy([[1, "Lớp K01 Chuyên sâu"], [2, "Còn 1 việc trước khai giảng"], [2, "Nhân sự mặc định của lớp"], [2, "Nhân sự lớp"], [2, "Phân công riêng từng buổi"]]);
    await act(async () => { screen.getByRole("tab", { name: "Cài đặt" }).click(); });
    assertHeadingHierarchy([[1, "Lớp K01 Chuyên sâu"], [2, "Còn 1 việc trước khai giảng"], [2, "Cài đặt lớp"]]);
    await act(async () => { screen.getByRole("button", { name: /Thêm/ }).click(); });
    await act(async () => { screen.getByRole("menuitem", { name: "Tài liệu Bé Thông" }).click(); });
    assertHeadingHierarchy([[1, "Lớp K01 Chuyên sâu"], [2, "Còn 1 việc trước khai giảng"], [2, "Tài liệu cho Bé Thông: riêng lớp này"]]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /lop-cua-toi/[cohortId] (self-paced, live upcoming, live JIT) ────

test("route: /lop-cua-toi/[cohortId] (self-paced) renders headings with exact icons and hierarchy", async () => {
  const restore = stubNet({
    enrollments: [enrollmentFixture("self_paced")],
    sessions: [sessionFixture(1)],
    assignments: [],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <CohortHomePage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("HNCA Nâng Cao K01")));
    verifyHeadings("/lop-cua-toi/[cohortId]");
    assertAccessibleNames(["HNCA Nâng Cao K01", "Việc cần làm", "Nội dung khoá học"]);
    assertHeadingHierarchy([
      [1, "HNCA Nâng Cao K01"],
      [2, "Buổi 1: Khởi động"],
      [2, "Bé Thông"],
      [2, "Bé Thông"],
      [2, "Việc cần làm"],
      [2, "Nội dung khoá học"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /lop-cua-toi/[cohortId] (live upcoming) renders headings with exact icons and hierarchy", async () => {
  // Session in past, upcoming in future
  const now = Date.now();
  const pastSession = sessionFixture(1, {
    session_date: new Date(now - 100000).toISOString(),
    end_time: new Date(now - 50000).toISOString(),
    status: "completed",
  });

  const restore = stubNet({
    enrollments: [enrollmentFixture("live")],
    sessions: [pastSession],
    assignments: [],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <CohortHomePage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Sắp tới")));
    verifyHeadings("/lop-cua-toi/[cohortId]");
    assertAccessibleNames(["HNCA Nâng Cao K01", "Việc cần làm", "Sắp tới", "Lịch học của lớp", "Buổi đã học gần nhất"]);
    assertHeadingHierarchy([
      [1, "HNCA Nâng Cao K01"],
      [2, "4/9 buổi"],
      [2, "Bé Thông"],
      [2, "Bé Thông"],
      [2, "Việc cần làm"],
      [2, "Sắp tới"],
      [2, "Lịch học của lớp"],
      [2, "Buổi đã học gần nhất"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /lop-cua-toi/[cohortId] (live JIT) renders headings with exact icons and hierarchy", async () => {
  // Session starting in 15 mins -> JIT active with headline
  const now = Date.now();
  const jitSession = sessionFixture(1, {
    session_date: new Date(now + 15 * 60 * 1000).toISOString(),
    end_time: new Date(now + 135 * 60 * 1000).toISOString(),
  });
  const upcomingSession = sessionFixture(2, {
    session_date: new Date(now + 24 * 3600 * 1000).toISOString(),
    end_time: new Date(now + 26 * 3600 * 1000).toISOString(),
    lesson: { id: 2, order_index: 2, title: "Buổi 2: Kế tiếp", description: "Mô tả" },
  });

  const restore = stubNet({
    enrollments: [enrollmentFixture("live")],
    sessions: [jitSession, upcomingSession],
    assignments: [],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <CohortHomePage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Buổi 1: Khởi động" })));
    verifyHeadings("/lop-cua-toi/[cohortId]");
    assertAccessibleNames(["HNCA Nâng Cao K01", "Buổi 1: Khởi động", "Việc cần làm", "Sắp tới", "Lịch học của lớp"]);
    assertHeadingHierarchy([
      [1, "HNCA Nâng Cao K01"],
      [2, "Buổi 1: Khởi động"],
      [2, "Bé Thông"],
      [2, "Bé Thông"],
      [2, "Việc cần làm"],
      [2, "Sắp tới"],
      [2, "Lịch học của lớp"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /lop-cua-toi/[cohortId]/bai-tap ──────────────────────────────────

test("route: /lop-cua-toi/[cohortId]/bai-tap renders h1 'Bài tập' without icon", async () => {
  const restore = stubNet({
    enrollments: [enrollmentFixture()],
    assignments: [assignmentFixture(1)],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <AssignmentsPage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getAllByText("Bài tập 1").length > 0));
    verifyHeadings("/lop-cua-toi/[cohortId]/bai-tap");
    assertAccessibleNames(["Bài tập"]);
    assertHeadingHierarchy([[1, "Bài tập"], [2, "Cần làm"], [2, "Tiến độ khoá học"], [2, "Hạn nộp sắp tới"], [2, "Bé Thông"]]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /lop-cua-toi/[cohortId]/lich-hoc (live vs self-paced) ───────────

test("route: /lop-cua-toi/[cohortId]/lich-hoc (live) renders h1 'Lịch học' without icon", async () => {
  const restore = stubNet({
    enrollments: [enrollmentFixture("live")],
    sessions: [sessionFixture(1)],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SchedulePage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Buổi 1: Khởi động")));
    verifyHeadings("/lop-cua-toi/[cohortId]/lich-hoc");
    assertAccessibleNames(["Lịch học"]);
    assertHeadingHierarchy([[1, "Lịch học"], [2, "Tiếp theo"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /lop-cua-toi/[cohortId]/lich-hoc (self-paced) renders h1 'Bài học' without icon", async () => {
  const restore = stubNet({
    enrollments: [enrollmentFixture("self_paced")],
    sessions: [sessionFixture(1)],
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SchedulePage params={Promise.resolve({ cohortId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Buổi 1: Khởi động")));
    verifyHeadings("/lop-cua-toi/[cohortId]/lich-hoc");
    assertAccessibleNames(["Bài học"]);
    assertHeadingHierarchy([[1, "Bài học"], [2, "Nội dung khoá học"]]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /lop-cua-toi/[cohortId]/bai-tap/[assignmentId] ──────────────────

test("route: /lop-cua-toi/[cohortId]/bai-tap/[assignmentId] renders headings with exact icons and hierarchy", async () => {
  const restore = stubNet({
    enrollments: [enrollmentFixture()],
    sessionDetail: sessionFixture(1, {
      is_released: true,
      assignment: {
        id: 1,
        title: "Bài tập 1",
        prompt_markdown: "Mô tả",
        max_attempts: 3,
        deadline: "2026-09-20T17:00:00.000Z",
      },
    }),
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <AssignmentSubmitPage params={Promise.resolve({ cohortId: "1", assignmentId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Nộp bài" })));
    verifyHeadings("/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]");
    assertAccessibleNames(["Bài tập 1", "Yêu cầu", "Lịch sử nộp bài", "Nộp bài"]);
    assertHeadingHierarchy([
      [1, "Bài tập 1"],
      [2, "Yêu cầu"],
      [3, "Lịch sử nộp bài"],
      [3, "Nộp bài"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /lop-cua-toi/[cohortId]/buoi/[sessionId] ────────────────────────

test("route: /lop-cua-toi/[cohortId]/buoi/[sessionId] (not released) renders headings with exact icons and hierarchy", async () => {
  const unreleasedDetail = sessionFixture(1, {
    is_released: false,
    location: { name: "Cơ sở 1", address: "123 Đường A", map_url: "https://maps.example.com" },
  });

  const restore = stubNet({
    enrollments: [enrollmentFixture()],
    sessionDetail: unreleasedDetail,
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "1", sessionId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Nội dung buổi học sẽ hiện khi lớp mở buổi này.")));
    verifyHeadings("/lop-cua-toi/[cohortId]/buoi/[sessionId]");
    assertAccessibleNames(["Buổi 1: Khởi động", "Học trực tuyến và tại lớp", "Nội dung buổi", "Ghi hình và phụ đề"]);
    assertHeadingHierarchy([
      [1, "Buổi 1: Khởi động"],
      [2, "Học trực tuyến và tại lớp"],
      [2, "Để hoàn thành buổi này"],
      [2, "Nội dung buổi"],
      [2, "Ghi hình và phụ đề"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /lop-cua-toi/[cohortId]/buoi/[sessionId] (released full) renders headings with exact icons, PlayCircle, and hierarchy", async () => {
  const fullDetail = sessionFixture(1, {
    is_released: true,
    location: { name: "Cơ sở 1", address: "123 Đường A", map_url: "https://maps.example.com" },
    video: { provider: "youtube", video_id: "dQw4w9WgXcQ" },
    recording: { provider: "youtube", video_id: "dQw4w9WgXcQ" },
    assignment: {
      id: 1,
      title: "Bài tập 1",
      prompt_markdown: "Mô tả",
      max_attempts: 3,
      deadline: "2026-09-20T17:00:00.000Z",
    },
  });

  const restore = stubNet({
    enrollments: [enrollmentFixture()],
    sessionDetail: fullDetail,
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "1", sessionId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Tài liệu buổi 1")));
    verifyHeadings("/lop-cua-toi/[cohortId]/buoi/[sessionId]");
    assertAccessibleNames([
      "Buổi 1: Khởi động",
      "Học trực tuyến và tại lớp",
      "Nội dung buổi",
      "Ghi hình và phụ đề",
      "Học liệu",
      "Video bài học",
      "Ghi hình buổi học",
      "Bài về nhà",
    ]);
    assertHeadingHierarchy([
      [1, "Buổi 1: Khởi động"],
      [2, "Học trực tuyến và tại lớp"],
      [2, "Để hoàn thành buổi này"],
      [2, "Nội dung buổi"],
      [2, "Ghi hình và phụ đề"],
      [2, "Học liệu"],
      [2, "Video bài học"],
      [2, "Ghi hình buổi học"],
      [2, "Bài về nhà"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /lop-cua-toi/[cohortId]/buoi/[sessionId] (released minimal) renders headings with exact icons and hierarchy", async () => {
  const minimalDetail = sessionFixture(1, {
    is_released: true,
    location: { name: "Cơ sở 1", address: "123 Đường A", map_url: "https://maps.example.com" },
    video: null,
    recording: null,
    assignment: null,
  });

  const restore = stubNet({
    enrollments: [enrollmentFixture()],
    sessionDetail: minimalDetail,
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "1", sessionId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Tài liệu buổi 1")));
    verifyHeadings("/lop-cua-toi/[cohortId]/buoi/[sessionId]");
    assertAccessibleNames(["Buổi 1: Khởi động", "Học trực tuyến và tại lớp", "Nội dung buổi", "Học liệu"]);
    assertHeadingHierarchy([
      [1, "Buổi 1: Khởi động"],
      [2, "Học trực tuyến và tại lớp"],
      [2, "Để hoàn thành buổi này"],
      [2, "Nội dung buổi"],
      [2, "Ghi hình và phụ đề"],
      [2, "Học liệu"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Route: /thong-bao ──────────────────────────────────────────────────────

test("route: /thong-bao renders h1 'Thông báo' without icon", async () => {
  const restore = stubNet({ notifications: [notificationFixture()] });
  try {
    await act(async () => {
      renderInShell(<NotificationsPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Buổi học đã đổi lịch")));
    verifyHeadings("/thong-bao");
    assertAccessibleNames(["Thông báo"]);
    assertHeadingHierarchy([[1, "Thông báo"], [2, "Tất cả thông báo"]]);
  } finally {
    restore();
    cleanup();
  }
});

test("route: /ho-so renders h1 'Hồ sơ' and h2 'Zalo' without icons", async () => {
  const restore = stubNet();
  try {
    await act(async () => {
      renderInShell(<ProfilePage />);
    });
    await waitFor(() => assert.ok(screen.getByText("hocvien@example.test")));
    // `ZaloSection` tải RIÊNG (`GET /v1/me/zalo-link`, useAsync riêng) — chờ nó xong trước khi
    // đếm heading, không đua timing với useAsync("profile", getMe) ở trên.
    await waitFor(() => assert.ok(screen.getByText("Chưa liên kết")));
    verifyHeadings("/ho-so");
    assertAccessibleNames(["Hồ sơ", "Zalo"]);
    assertHeadingHierarchy([
      [1, "Hồ sơ"],
      [2, "Thông tin cá nhân"],
      [2, "Zalo"],
    ]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Duplicates: thẻ Vào lớp (địa điểm) and Học liệu ──────────────────────────

test("duplicates: 'Học trực tuyến và tại lớp' and 'Học liệu' headings have no svg, but their bodies have lucide-map-pin and lucide-file-text", async () => {
  const detailWithMedia = sessionFixture(1, {
    is_released: true,
    location: { name: "Cơ sở 1", address: "123 Đường A", map_url: "https://maps.example.com" },
  });

  const restore = stubNet({
    enrollments: [enrollmentFixture()],
    sessionDetail: detailWithMedia,
  });
  try {
    await act(async () => {
      renderInShell(
        <Suspense fallback={null}>
          <SessionDetailPage params={Promise.resolve({ cohortId: "1", sessionId: "1" })} />
        </Suspense>,
      );
    });
    await waitFor(() => assert.ok(screen.getByText("Tài liệu buổi 1")));

    const diaDiemHeading = screen.getByRole("heading", { name: "Học trực tuyến và tại lớp" });
    assert.equal(diaDiemHeading.querySelectorAll("svg").length, 0, "Heading của thẻ Vào lớp must contain NO svg");

    const hocLieuHeading = screen.getByRole("heading", { name: "Học liệu" });
    assert.equal(hocLieuHeading.querySelectorAll("svg").length, 0, "Heading 'Học liệu' must contain NO svg");

    // Check bodies
    assert.equal(
      document.querySelectorAll("svg.lucide-map-pin").length > 0,
      true,
      "Thẻ Vào lớp (địa điểm) must contain svg.lucide-map-pin",
    );

    assert.equal(
      document.querySelectorAll("svg.lucide-file-text").length > 0,
      true,
      "Section body for 'Học liệu' must contain svg.lucide-file-text",
    );
  } finally {
    restore();
    cleanup();
  }
});
