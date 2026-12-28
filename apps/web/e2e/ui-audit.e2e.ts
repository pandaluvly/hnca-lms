// Kiểm trên trình duyệt thật các màn chính của web (ADR-006, scripts/ui-audit.mjs): axe, chữ dưới 12px, vùng bấm và ở 2560+ là bố cục 4K.
// Phát hiện được so với .ui-audit-baseline.json (áp dần): hiện trạng chỉ được GHI NHẬN, không sửa ở đây; PR nào thêm một phát hiện,
// hoặc hạ số đếm mà không hạ baseline, đều đỏ.
//
// Mỗi màn assert một thành phần riêng của màn đó (từ fixture) TRƯỚC khi đo, để không đo nhầm trang lỗi, trang chuyển hướng đăng nhập
// hay khung rỗng. Dữ liệu và đăng nhập đều là mock phía trình duyệt (mock-api.ts), không có app source nào bị đổi.
// Không audit: trang Zoom (`public/zoom/`, COOP/COEP) và trang có trình phát video.
// Profile (ui-patterns-chung.md §18): dưới 1024 là cảm ứng (≥ 44px), từ 1024 là chuột (web quản trị: ≥ 32 / 28).
import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";
import { auditPage, expectWithinBaseline } from "../../../scripts/ui-audit.mjs";
import * as fx from "./fixtures";
import { installApi } from "./mock-api";
import { AUDIT_APP_ROOT, AUDIT_BASELINE, AUDIT_SEEN_LOG } from "./ui-audit-paths";

type Screen = {
  /** Phần đầu của khoá baseline: `<tên>@<rộng>-light`. */
  readonly name: string;
  readonly role: fx.Role | null;
  readonly path: string;
  /** Khung nội dung mà ở 2560+ không được rộng quá 1600px; mặc định `main` (mỗi trang tự đặt max-width lên `main`). */
  readonly content?: string;
  /** Chờ một thành phần RIÊNG của màn này (chữ lấy từ fixture) hiện ra. */
  readonly ready: (page: Page) => Promise<void>;
};

const visible = (page: Page, text: string | RegExp) => expect(page.getByText(text).first()).toBeVisible();

const SCREENS: readonly Screen[] = [
  { name: "dang-nhap", role: null, path: "/dang-nhap", content: "main > div", ready: async (p) => expect(p.getByRole("heading", { name: "Đăng nhập" })).toBeVisible() },
  { name: "chung-nhan", role: null, path: `/chung-nhan/${fx.CERT_CODE}`, ready: async (p) => visible(p, fx.certificatePublic.data.ten_khoa) },
  { name: "lop-cua-toi", role: "student", path: "/lop-cua-toi", ready: async (p) => visible(p, fx.enrollments.data[0]!.cohort.title) },
  { name: "lop-chi-tiet", role: "student", path: `/lop-cua-toi/${fx.COHORT_LIVE}`, ready: async (p) => visible(p, "Việc cần làm") },
  { name: "bai-tap", role: "student", path: `/lop-cua-toi/${fx.COHORT_LIVE}/bai-tap/${fx.ASSIGNMENT_OPEN}`, ready: async (p) => expect(p.getByRole("heading", { name: fx.myAssignmentsLive.data[0]!.title })).toBeVisible() },
  { name: "giang-vien", role: "trainer", path: "/giang-vien", ready: async (p) => expect(p.getByRole("heading", { name: "Cần xử lý" })).toBeVisible() },
  { name: "bai-can-cham", role: "trainer", path: "/giang-vien/bai-can-cham", ready: async (p) => visible(p, "Phạm Thu Hà") },
  { name: "quan-tri", role: "admin", path: "/quan-tri", ready: async (p) => visible(p, fx.adminOverview.data.upcoming_sessions[0]!.lesson_title) },
  { name: "quan-tri-lop", role: "admin", path: "/quan-tri/lop", ready: async (p) => visible(p, fx.staffCohorts.data[0]!.title) },
  { name: "thong-bao", role: "student", path: "/thong-bao", ready: async (p) => visible(p, fx.notificationsAll[0]!.title) },
];

const names = SCREENS.map((screen) => screen.name);
const duplicate = names.find((name, i) => names.indexOf(name) !== i);
if (duplicate) throw new Error(`ui-audit.e2e.ts: tên màn "${duplicate}" xuất hiện hai lần; khoá baseline lấy từ tên này`);

for (const screen of SCREENS) {
  test(`ui-audit ${screen.name}`, async ({ page }) => {
    await page.clock.setFixedTime(fx.NOW);
    const api = await installApi(page, screen.role);
    await page.goto(screen.path, { waitUntil: "networkidle" });
    await screen.ready(page);
    expect(api.unmatched, "lời gọi API không có trong fixture").toEqual([]);

    const width = page.viewportSize()!.width;
    const findings = await auditPage(page, { profile: width >= 1024 ? "pointer" : "touch", content: screen.content ?? "main", maxContentWidth: 1600, appRoot: AUDIT_APP_ROOT });
    // Bản axe module nạp vào trang phải đúng bản ghim ở package.json của app: baseline đo theo bản đó (lệch bản ⇒ đổi số đếm).
    expect(findings.axeVersion, "axe-core đã chạy trong trang").toBe(axe.version);
    expectWithinBaseline(findings, { key: `${screen.name}@${width}-light`, baselinePath: AUDIT_BASELINE, seenLog: AUDIT_SEEN_LOG });
  });
}
