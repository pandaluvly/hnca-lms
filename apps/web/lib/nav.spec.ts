/**
 * `lib/nav.ts` — mục điều hướng của `AppShell` (D9).
 *
 * Bảng tổ hợp vai theo acceptance row T1 ("Menu đúng theo vai, gồm người hai
 * vai") — counterexample nêu rõ: đọc `roles[0]` thay vì kiểm tập hợp. Bài kiểm
 * ở đây dùng `.map((i) => i.key)` (một TẬP HỢP khoá), không đọc phần tử đầu.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  bellAriaLabel,
  bellBadgeText,
  cohortIdFromPathname,
  isNavItemActive,
  KHU_VUC_HREF,
  khuVucCuaVai,
  menuTaiKhoanItems,
  navItemsFor,
  workspaceFromPathname,
  type NavItem,
} from "./nav.js";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../app");


const KEYS = (roles: readonly string[], cohortId: string | null = "12") =>
  navItemsFor(roles, cohortId).map((i) => i.key);

test("student → sidebar và ☰ có 5 mục, không có Thông báo", () => {
  assert.deepEqual(KEYS(["student"]), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "ho-so"]);
});

test("trainer (không student) → Lớp + Hồ sơ, không có Thông báo", () => {
  assert.deepEqual(KEYS(["trainer"]), ["lop-staff", "ho-so"]);
});

test("academic_admin (không student) → lối vào Quản trị + Hồ sơ, không có Thông báo", () => {
  assert.deepEqual(KEYS(["academic_admin"]), ["lop-staff", "ho-so"]);
});

test("lối vào khu staff: trainer = Lớp (book-open), academic_admin = Quản trị (shield-check, cùng icon mục Quản trị ở khu giảng viên)", () => {
  // Counterexample: icon để `null`, trỏ nhầm icon khác, hoặc lối vào Quản trị mang icon sách như "Lớp".
  const lop = navItemsFor(["trainer"], "12").find((i) => i.key === "lop-staff");
  assert.equal(lop?.icon, "book-open");
  const qt = navItemsFor(["academic_admin"], "12").find((i) => i.key === "lop-staff");
  assert.equal(qt?.label, "Quản trị");
  assert.equal(qt?.icon, "shield-check");
  const qtTuGiangVien = navItemsFor(["trainer", "academic_admin"], null, null, "giang-vien").find((i) => i.key === "quan-tri");
  assert.equal(qtTuGiangVien?.icon, qt?.icon);
});

test("icon theo nghĩa: Học viên (giảng viên, quản trị) = users, Hồ sơ = user, Khoá học = graduation-cap", () => {
  const gv = navItemsFor(["trainer"], null, null, "giang-vien");
  assert.equal(gv.find((i) => i.key === "hoc-vien")?.icon, "users");
  assert.equal(gv.find((i) => i.key === "ho-so")?.icon, "user");
  const qt = navItemsFor(["academic_admin"], null, null, "quan-tri");
  assert.equal(qt.find((i) => i.key === "qt-hoc-vien")?.icon, "users");
  assert.equal(qt.find((i) => i.key === "ho-so")?.icon, "user");
  assert.equal(navItemsFor(["student"], "12").find((i) => i.key === "khoa-hoc")?.icon, "graduation-cap");
});

test("admin + student → CẢ HAI nhóm cộng lại, không có Thông báo", () => {
  assert.deepEqual(KEYS(["student", "academic_admin"]), [
    "tong-quan",
    "lich-hoc",
    "bai-tap",
    "khoa-hoc",
    "lop-staff",
    "ho-so",
  ]);
});

test("tab dưới: học viên có đúng ba mục, staff có Lớp và Hồ sơ", () => {
  const mobileKeys = (roles: readonly string[]) => navItemsFor(roles, "12").filter((item) => item.mobile === true).map((item) => item.key);
  assert.deepEqual(mobileKeys(["student"]), ["tong-quan", "lich-hoc", "bai-tap"]);
  assert.deepEqual(mobileKeys(["academic_admin"]), ["lop-staff", "ho-so"]);
  assert.deepEqual(mobileKeys(["student", "academic_admin"]), ["tong-quan", "lich-hoc", "bai-tap"]);
});

test("thứ tự phần tử trong `roles` KHÔNG đổi kết quả — kiểm tập hợp, không đọc roles[0]", () => {
  // Counterexample T1: cài đặt đọc `roles[0]` sẽ cho hai mảng dưới đây HAI kết
  // quả khác nhau (roles[0] là "trainer" ở mảng đầu, "student" ở mảng sau).
  assert.deepEqual(KEYS(["trainer", "student"]), KEYS(["student", "trainer"]));
});

test("không vai nào (mảng rỗng) → chỉ Hồ sơ", () => {
  assert.deepEqual(KEYS([]), ["ho-so"]);
});

test("vai lạ không tự nới ra vai học viên hay staff", () => {
  assert.deepEqual(KEYS(["ke_toan"]), ["ho-so"]);
});

// ── Phase 3 PR B — khu giảng viên ────────────────────────────────────────

test("workspaceFromPathname: chỉ /giang-vien và các đường con thuộc khu giảng viên", () => {
  assert.equal(workspaceFromPathname("/giang-vien"), "giang-vien");
  assert.equal(workspaceFromPathname("/giang-vien/123"), "giang-vien");
  assert.equal(workspaceFromPathname("/giang-vien-lop"), "khac");
  assert.equal(workspaceFromPathname("/lop-cua-toi/12"), "khac");
});

test("không truyền khu → nav học viên/admin/cả hai không có Thông báo", () => {
  assert.deepEqual(KEYS(["student"]), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "ho-so"]);
  assert.deepEqual(KEYS(["academic_admin"]), ["lop-staff", "ho-so"]);
  assert.deepEqual(KEYS(["student", "academic_admin"]), [
    "tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "lop-staff", "ho-so",
  ]);
});

test("C8: trainer + student ở khu giảng viên có bốn mục desktop và đúng ba tab mobile", () => {
  const items = navItemsFor(["trainer", "student"], null, null, "giang-vien");
  assert.deepEqual(items.map((item) => item.key), ["tong-quan", "bai-can-cham", "lop-staff", "hoc-vien", "ho-so"]);
  assert.deepEqual(items.filter((item) => item.mobile).map((item) => item.key), ["tong-quan", "bai-can-cham", "lop-staff"]);
  assert.equal(items.some((item) => item.key === "lich-hoc" || item.key === "bai-tap"), false);
});

test("B4: mọi href nav khu giảng viên đều có page thật, không trỏ trang PR C", () => {
  const items = navItemsFor(["trainer"], null, null, "giang-vien");
  const pages: Record<string, string> = {
    "/giang-vien": "giang-vien/page.tsx",
    "/giang-vien/bai-can-cham": "giang-vien/bai-can-cham/page.tsx",
    "/giang-vien/lop": "giang-vien/lop/page.tsx",
    "/giang-vien/hoc-vien": "giang-vien/hoc-vien/page.tsx",
    "/ho-so": "ho-so/page.tsx",
  };
  for (const item of items) {
    const page = pages[item.href];
    if (page === undefined) assert.fail(`${item.href} chưa có page được khai báo`);
    assert.equal(existsSync(resolve(APP, "(shell)", page)), true, item.href);
  }
});

// ── D15 (DR §7, Plan C task 6) — nhãn mục "Lịch học"/"Bài học" theo `delivery_mode` ────────────

test("delivery_mode = 'self_paced' → mục nhãn 'Bài học' (không phải 'Lịch học')", () => {
  const items = navItemsFor(["student"], "12", "self_paced");
  const lichHoc = items.find((i) => i.key === "lich-hoc");
  assert.equal(lichHoc?.label, "Bài học");
});

test("delivery_mode = 'live' → GIỮ NGUYÊN nhãn 'Lịch học'", () => {
  const items = navItemsFor(["student"], "12", "live");
  const lichHoc = items.find((i) => i.key === "lich-hoc");
  assert.equal(lichHoc?.label, "Lịch học");
});

test("delivery_mode bỏ qua (không truyền) → GIỮ NGUYÊN nhãn 'Lịch học' (mặc định null, không vỡ chỗ gọi cũ)", () => {
  const items = navItemsFor(["student"], "12");
  const lichHoc = items.find((i) => i.key === "lich-hoc");
  assert.equal(lichHoc?.label, "Lịch học");
});

test("delivery_mode giá trị lạ → GIỮ NGUYÊN nhãn 'Lịch học', không tự đoán (W-13)", () => {
  const items = navItemsFor(["student"], "12", "mot_gia_tri_la");
  const lichHoc = items.find((i) => i.key === "lich-hoc");
  assert.equal(lichHoc?.label, "Lịch học");
});

test("delivery_mode KHÔNG đổi key/href/icon, chỉ đổi label", () => {
  const live = navItemsFor(["student"], "12", "live").find((i) => i.key === "lich-hoc");
  const selfPaced = navItemsFor(["student"], "12", "self_paced").find((i) => i.key === "lich-hoc");
  assert.equal(live?.href, selfPaced?.href);
  assert.equal(live?.icon, selfPaced?.icon);
});

// ── cohortIdFromPathname ────────────────────────────────────────────────

test("cohortIdFromPathname: khớp id ngay sau /lop-cua-toi/", () => {
  assert.equal(cohortIdFromPathname("/lop-cua-toi/12"), "12");
  assert.equal(cohortIdFromPathname("/lop-cua-toi/12/lich-hoc"), "12");
  assert.equal(cohortIdFromPathname("/lop-cua-toi/12/buoi/9"), "12");
});

test("cohortIdFromPathname: không khớp ⇒ null (danh sách, staff, root)", () => {
  assert.equal(cohortIdFromPathname("/lop-cua-toi"), null);
  assert.equal(cohortIdFromPathname("/giang-vien/12"), null);
  assert.equal(cohortIdFromPathname("/"), null);
});

// ── Chưa chọn lớp: ba mục học viên rơi về /lop-cua-toi, KHÔNG trỏ undefined ──

test("cohortId null ⇒ Tổng quan/Lịch học/Bài tập đều trỏ về /lop-cua-toi", () => {
  const items = navItemsFor(["student"], null);
  const byKey = (k: NavItem["key"]) => items.find((i) => i.key === k)?.href;
  assert.equal(byKey("tong-quan"), "/lop-cua-toi");
  assert.equal(byKey("lich-hoc"), "/lop-cua-toi");
  assert.equal(byKey("bai-tap"), "/lop-cua-toi");
});

// ── isNavItemActive — đúng MỘT mục "đang đứng", không phải cả cụm ────────

test("cohortId null ở /lop-cua-toi: ĐÚNG Tổng quan đang đứng, Lịch học/Bài tập không sáng dù href trùng nhau", () => {
  const items = navItemsFor(["student"], null);
  const active = items.filter((i) => isNavItemActive(i, "/lop-cua-toi", null)).map((i) => i.key);
  assert.deepEqual(active, ["tong-quan"]);
});

test("cohortId null ở trang khác (/thong-bao, /khoa-hoc) → Tổng quan không sáng", () => {
  const items = navItemsFor(["student"], null);
  for (const [pathname, expected] of [["/thong-bao", []], ["/khoa-hoc", ["khoa-hoc"]]] as const) {
    const active = items.filter((i) => isNavItemActive(i, pathname, null)).map((i) => i.key);
    assert.deepEqual(active, expected, pathname);
  }
});

test("/lop-cua-toi/12 → đúng Tổng quan đang đứng", () => {
  const items = navItemsFor(["student"], "12");
  const active = items.filter((i) => isNavItemActive(i, "/lop-cua-toi/12", "12")).map((i) => i.key);
  assert.deepEqual(active, ["tong-quan"]);
});

test("/lop-cua-toi/12/lich-hoc → đúng Lịch học đang đứng", () => {
  const items = navItemsFor(["student"], "12");
  const active = items
    .filter((i) => isNavItemActive(i, "/lop-cua-toi/12/lich-hoc", "12"))
    .map((i) => i.key);
  assert.deepEqual(active, ["lich-hoc"]);
});

test("/lop-cua-toi/12/buoi/9 (chi tiết buổi, Task 2) → vẫn tính là Lịch học đang đứng", () => {
  const items = navItemsFor(["student"], "12");
  const active = items
    .filter((i) => isNavItemActive(i, "/lop-cua-toi/12/buoi/9", "12"))
    .map((i) => i.key);
  assert.deepEqual(active, ["lich-hoc"]);
});

test("/lop-cua-toi/12/bai-tap → đúng Bài tập đang đứng", () => {
  const items = navItemsFor(["student"], "12");
  const active = items
    .filter((i) => isNavItemActive(i, "/lop-cua-toi/12/bai-tap", "12"))
    .map((i) => i.key);
  assert.deepEqual(active, ["bai-tap"]);
});

test("cohortId LỆCH với pathname (bug giả định: quên cập nhật cohortId) → KHÔNG mục nào khớp", () => {
  // `isNavItemActive` không đọc `item.href` để so — nó dựng lại đường dẫn kỳ
  // vọng từ `cohortId` được TRUYỀN VÀO. Truyền sai `cohortId` (không khớp
  // pathname thật) mô phỏng đúng lớp bug "AppShell cache cohortId cũ, chưa
  // suy lại theo pathname mới" — kết quả phải là KHÔNG mục nào "đang đứng",
  // không phải đoán bừa sang lớp khác.
  const items = navItemsFor(["student"], "34");
  const active = items.filter((i) => isNavItemActive(i, "/lop-cua-toi/12/lich-hoc", "34"));
  assert.deepEqual(active, []);
});

test("/thong-bao → không mục nav nào đang đứng vì chỉ có chuông", () => {
  const items = navItemsFor(["student", "trainer"], null);
  const active = items.filter((i) => isNavItemActive(i, "/thong-bao", null)).map((i) => i.key);
  assert.deepEqual(active, []);
});

test("/ho-so → đúng Hồ sơ đang đứng, bất kể vai", () => {
  const items = navItemsFor(["student", "trainer"], null);
  const active = items.filter((i) => isNavItemActive(i, "/ho-so", null)).map((i) => i.key);
  assert.deepEqual(active, ["ho-so"]);
});

test("/ho-so: tab dưới của học viên không sáng mục nào (Hồ sơ nằm ở ☰ và sidebar, không phải tab dưới)", () => {
  for (const roles of [["student"], ["student", "trainer"], ["student", "academic_admin"]] as const) {
    for (const cohortId of ["12", null]) {
      const tabDuoi = navItemsFor(roles, cohortId).filter((item) => item.mobile === true);
      assert.deepEqual(tabDuoi.map((item) => item.key), ["tong-quan", "lich-hoc", "bai-tap"], `${roles.join("+")} · ${String(cohortId)}`);
      assert.deepEqual(
        tabDuoi.filter((item) => isNavItemActive(item, "/ho-so", cohortId)).map((item) => item.key),
        [],
        `${roles.join("+")} · cohort ${String(cohortId)}: tab dưới không được sáng ở /ho-so`,
      );
    }
  }
});

test("/quan-tri/12 → đúng Lớp (staff) đang đứng", () => {
  const items = navItemsFor(["academic_admin"], null);
  const active = items.filter((i) => isNavItemActive(i, "/quan-tri/12", null)).map((i) => i.key);
  assert.deepEqual(active, ["lop-staff"]);
});

test("B5: /giang-vien và chi tiết lớp chỉ có một mục current", () => {
  const items = navItemsFor(["trainer"], null, null, "giang-vien");
  assert.deepEqual(
    items.filter((item) => isNavItemActive(item, "/giang-vien", null)).map((item) => item.key),
    ["tong-quan"],
  );
  assert.deepEqual(
    items.filter((item) => isNavItemActive(item, "/giang-vien/123", null)).map((item) => item.key),
    ["lop-staff"],
  );
});

test("C3-fix: roster lớp chỉ kích hoạt Học viên, còn chi tiết lớp chỉ kích hoạt Lớp dạy", () => {
  const items = navItemsFor(["trainer"], null, null, "giang-vien");
  assert.deepEqual(
    items.filter((item) => isNavItemActive(item, "/giang-vien/123/hoc-vien", null)).map((item) => item.key),
    ["hoc-vien"],
  );
  assert.deepEqual(
    items.filter((item) => isNavItemActive(item, "/giang-vien/123", null)).map((item) => item.key),
    ["lop-staff"],
  );
});

// ── Chữ badge chuông (BB-2) — bảng biên, tách khỏi timing `fetch` của AppShell ──

test("bellBadgeText: null (chưa tải/lỗi) → ẩn badge", () => {
  assert.equal(bellBadgeText(null), null);
});

test("bellBadgeText: 0 (đã tải, sạch) → ẩn badge — KHÔNG hiện '0' thừa", () => {
  // Counterexample thật: `unreadCount !== null` (thiếu `> 0`) sẽ trả `"0"` ở
  // đây — sai, vì "0" là một con số đọc được, không phải giá trị ẩn.
  assert.equal(bellBadgeText(0), null);
});

test("bellBadgeText: >0 → CHỮ đúng số, đọc được (BB-2)", () => {
  assert.equal(bellBadgeText(1), "1");
  assert.equal(bellBadgeText(5), "5");
  assert.equal(bellBadgeText(42), "42");
});

test("bellAriaLabel: null/0 → 'Thông báo' trơn; >0 → kèm số", () => {
  assert.equal(bellAriaLabel(null), "Thông báo");
  assert.equal(bellAriaLabel(0), "Thông báo");
  assert.equal(bellAriaLabel(3), "Thông báo — 3 chưa đọc");
});

test("mục Khoá học trỏ /khoa-hoc, chỉ đang đứng ở /khoa-hoc; staff không có mục này", () => {
  const item = navItemsFor(["student"], "12").find((i) => i.key === "khoa-hoc");
  assert.equal(item?.href, "/khoa-hoc");
  assert.equal(isNavItemActive(item!, "/khoa-hoc", null), true);
  assert.equal(isNavItemActive(item!, "/lop-cua-toi", null), false);
  assert.equal(isNavItemActive(item!, "/khoa-hocx", null), false);
  assert.equal(KEYS(["trainer"]).includes("khoa-hoc"), false);
});

test("khuVucCuaVai: đủ khu theo vai, thứ tự cố định Quản trị · Giảng viên · Học viên, không phụ thuộc thứ tự mảng", () => {
  assert.deepEqual(khuVucCuaVai(["trainer", "super_admin"]), ["quan-tri", "giang-vien"]);
  assert.deepEqual(khuVucCuaVai(["student", "mentor", "academic_admin"]), ["quan-tri", "giang-vien", "hoc-vien"]);
  assert.deepEqual(khuVucCuaVai(["student"]), ["hoc-vien"]);
  assert.deepEqual(khuVucCuaVai(["mentor"]), ["giang-vien"]);
  assert.deepEqual(khuVucCuaVai([]), []);
  assert.deepEqual(khuVucCuaVai(["admin", "teacher"]), []);
});

test("KHU_VUC_HREF: mỗi khu trỏ về trang vào có thật của khu đó", () => {
  assert.deepEqual(KHU_VUC_HREF, { "quan-tri": "/quan-tri", "giang-vien": "/giang-vien", "hoc-vien": "/lop-cua-toi" });
  for (const href of Object.values(KHU_VUC_HREF)) {
    assert.equal(existsSync(resolve(APP, `(shell)${href}/page.tsx`)), true, href);
  }
});

test("C2: học viên từ 2 lớp, đang trong một lớp → thêm 'Lớp của tôi' (/lop-cua-toi), không lên tab dưới", () => {
  const items = navItemsFor(["student"], "12", null, "khac", 2);
  const lop = items.find((item) => item.key === "lop-cua-toi");
  assert.ok(lop, "thiếu mục 'Lớp của tôi'");
  assert.equal(lop.label, "Lớp của tôi");
  assert.equal(lop.href, "/lop-cua-toi");
  assert.equal(lop.mobile, false, "chỉ ở sidebar và ☰, không thêm tab dưới");
  assert.deepEqual(items.filter((item) => item.mobile === true).map((item) => item.key), ["tong-quan", "lich-hoc", "bai-tap"], "tab dưới giữ đúng ba mục");
  assert.equal(isNavItemActive(lop, "/lop-cua-toi", null), true);
  assert.equal(isNavItemActive(lop, "/lop-cua-toi/12", "12"), false);
});

test("C2: một lớp, hoặc chưa vào lớp nào → không có 'Lớp của tôi'", () => {
  assert.equal(navItemsFor(["student"], "12", null, "khac", 1).some((item) => item.key === "lop-cua-toi"), false);
  assert.equal(navItemsFor(["student"], null, null, "khac", 3).some((item) => item.key === "lop-cua-toi"), false);
  assert.equal(navItemsFor(["student"], "12").some((item) => item.key === "lop-cua-toi"), false);
});

// ── Khu quản trị: bốn tab dưới (P1-E, `SPEC-giao-dien-phase1 §7.1`) ─────────────────────

const QT = (roles: readonly string[] = ["academic_admin"]) => navItemsFor(roles, null, null, "quan-tri");

test("workspaceFromPathname: /quan-tri và mọi route con là khu quản trị, không lẫn /quan-tri-xxx", () => {
  for (const p of ["/quan-tri", "/quan-tri/lop", "/quan-tri/12", "/quan-tri/he-thong"]) assert.equal(workspaceFromPathname(p), "quan-tri", p);
  for (const p of ["/quan-trix", "/giang-vien/quan-tri", "/lop-cua-toi", "/ho-so"]) assert.notEqual(workspaceFromPathname(p), "quan-tri", p);
});

test("khu quản trị: đúng 4 mục tab dưới theo thứ tự Tổng quan · Lớp · Học viên · Hệ thống, trỏ đúng route", () => {
  for (const roles of [["academic_admin"], ["super_admin"], ["student", "academic_admin"], ["trainer", "super_admin"]]) {
    const tabDuoi = QT(roles).filter((i) => i.mobile === true);
    assert.deepEqual(
      tabDuoi.map((i) => [i.label, i.href]),
      [["Tổng quan", "/quan-tri"], ["Lớp", "/quan-tri/lop"], ["Học viên", "/quan-tri/hoc-vien"], ["Hệ thống", "/quan-tri/he-thong"]],
      roles.join("+"),
    );
    assert.ok(tabDuoi.every((i) => i.icon !== null), "mọi tab có icon");
  }
});

test("khu quản trị: Hồ sơ không ở tab dưới (vào ☰ và sidebar)", () => {
  const items = QT();
  const hoSo = items.find((i) => i.key === "ho-so");
  assert.ok(hoSo, "có Hồ sơ trong danh sách");
  assert.equal(hoSo.mobile, false);
  assert.equal(items.filter((i) => i.mobile === true).some((i) => i.key === "ho-so"), false);
});

test("khu quản trị: chỉ áp cho tài khoản CÓ vai quản trị; giảng viên mở /quan-tri vẫn nhận nav như cũ", () => {
  assert.deepEqual(navItemsFor(["trainer"], null, null, "quan-tri").map((i) => i.key), ["lop-staff", "ho-so"]);
  assert.deepEqual(navItemsFor(["student"], "12", null, "quan-tri").map((i) => i.key), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "ho-so"]);
});

test("khu quản trị: khu khác không đổi — workspace khac/giang-vien giữ nav cũ cho quản trị", () => {
  assert.deepEqual(navItemsFor(["academic_admin"], null, null, "khac").map((i) => i.key), ["lop-staff", "ho-so"]);
  assert.deepEqual(KEYS(["student", "academic_admin"]), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "lop-staff", "ho-so"]);
});

/** Mục TAB DƯỚI đang đứng ở `pathname`; luôn đúng một mục cho mọi đường dẫn dưới /quan-tri. */
function mucDangDung(pathname: string): string[] {
  return QT().filter((i) => i.mobile === true && isNavItemActive(i, pathname, null)).map((i) => i.label);
}

test("khu quản trị: bảng ca — mỗi đường dẫn sáng ĐÚNG MỘT mục", () => {
  const BANG: ReadonlyArray<readonly [string, string]> = [
    ["/quan-tri", "Tổng quan"],
    ["/quan-tri/lop", "Lớp"],
    ["/quan-tri/12", "Lớp"],
    ["/quan-tri/12/hoc-vien", "Lớp"],
    ["/quan-tri/hoc-vien", "Học viên"],
    ["/quan-tri/don-website", "Học viên"],
    ["/quan-tri/zalo", "Học viên"],
    ["/quan-tri/he-thong", "Hệ thống"],
    ["/quan-tri/nhom-zalo", "Hệ thống"],
    ["/quan-tri/usage-agy", "Hệ thống"],
  ];
  for (const [pathname, muc] of BANG) assert.deepEqual(mucDangDung(pathname), [muc], pathname);
});

test("khu quản trị: /ho-so và /thong-bao không sáng mục nào ở tab dưới", () => {
  for (const pathname of ["/ho-so", "/thong-bao"]) assert.deepEqual(mucDangDung(pathname), [], pathname);
});

// --- Mục "Tài liệu" (`.ai/DC-thu-vien-pr5a-web-doc.md` H1) ---

test("Tài liệu: chỉ hiện khi /me báo co_quyen_thu_vien; mặc định (cờ vắng) là ẩn ở mọi khu", () => {
  const khoa = (roles: readonly string[], workspace: "giang-vien" | "quan-tri" | "khac", coQuyen?: boolean) =>
    navItemsFor(roles, "12", null, workspace, 0, coQuyen).map((i) => i.key);
  for (const [roles, workspace] of [[["student"], "khac"], [["trainer"], "giang-vien"], [["academic_admin"], "quan-tri"], [["trainer"], "khac"]] as const) {
    assert.ok(!khoa(roles, workspace).includes("tai-lieu"), `${roles.join("+")}/${workspace}: không truyền cờ ⇒ ẩn`);
    assert.ok(!khoa(roles, workspace, false).includes("tai-lieu"), `${roles.join("+")}/${workspace}: cờ false ⇒ ẩn`);
    assert.ok(khoa(roles, workspace, true).includes("tai-lieu"), `${roles.join("+")}/${workspace}: cờ true ⇒ hiện`);
  }
});

test("Tài liệu: học viên xếp ngay sau Khoá học, không ở thanh dưới (vào ☰ ở 390); icon book-closed", () => {
  const items = navItemsFor(["student"], "12", null, "khac", 0, true);
  const keys = items.map((i) => i.key);
  assert.deepEqual(keys, ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "tai-lieu", "ho-so"]);
  const taiLieu = items.find((i) => i.key === "tai-lieu")!;
  assert.equal(taiLieu.href, "/tai-lieu");
  assert.equal(taiLieu.mobile, false);
  assert.equal(taiLieu.icon, "book-closed");
  assert.deepEqual(items.filter((i) => i.mobile === true).map((i) => i.key), ["tong-quan", "lich-hoc", "bai-tap"]);
});

test("Tài liệu: đứng đúng khi ở /tai-lieu và mọi trang bài; mục khác không sáng theo", () => {
  const items = navItemsFor(["student"], null, null, "khac", 0, true);
  const sang = (pathname: string) => items.filter((i) => isNavItemActive(i, pathname, null)).map((i) => i.key);
  assert.deepEqual(sang("/tai-lieu"), ["tai-lieu"]);
  assert.deepEqual(sang("/tai-lieu/file-la-su-that"), ["tai-lieu"]);
  assert.deepEqual(sang("/tai-lieu-khac"), []);
  assert.deepEqual(sang("/khoa-hoc"), ["khoa-hoc"]);
});

test("Tài liệu: staff thấy mục này ở khu giảng viên, khu quản trị và khi chỉ có vai staff ở trang dùng chung", () => {
  assert.deepEqual(navItemsFor(["trainer"], null, null, "giang-vien", 0, true).map((i) => i.key), ["tong-quan", "bai-can-cham", "lop-staff", "hoc-vien", "tai-lieu", "ho-so"]);
  assert.ok(navItemsFor(["academic_admin"], null, null, "quan-tri", 0, true).some((i) => i.key === "tai-lieu" && i.mobile === false));
  assert.deepEqual(navItemsFor(["mentor"], null, null, "khac", 0, true).map((i) => i.key), ["lop-staff", "tai-lieu", "ho-so"]);
});

test("Tài liệu: học viên thuần có đủ sáu mục ở thanh dưới từ 768 (cờ tablet), Tài liệu vẫn không ở thanh dưới 390", () => {
  const items = navItemsFor(["student"], "12", null, "khac", 0, true);
  assert.deepEqual(items.filter((i) => i.tablet === true).map((i) => i.key), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "tai-lieu", "ho-so"]);
  assert.deepEqual(items.filter((i) => i.mobile === true).map((i) => i.key), ["tong-quan", "lich-hoc", "bai-tap"]);
  assert.equal(items.find((i) => i.key === "tai-lieu")!.mobile, false);
});

test("Học viên nhiều lớp trong một lớp: 'Lớp của tôi' có ở menu nhưng không mang cờ tablet — thanh dưới 768 vẫn sáu mục", () => {
  const items = navItemsFor(["student"], "12", null, "khac", 2, true);
  assert.ok(items.some((i) => i.key === "lop-cua-toi"));
  assert.equal(items.find((i) => i.key === "lop-cua-toi")!.tablet === true, false);
  assert.equal(items.find((i) => i.key === "lop-cua-toi")!.mobile, false);
  assert.deepEqual(items.filter((i) => i.tablet === true).map((i) => i.key), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "tai-lieu", "ho-so"]);
});

test("Tài liệu: học viên chưa có quyền đọc vẫn có cờ tablet cho các mục còn lại (năm mục, không có Tài liệu)", () => {
  const items = navItemsFor(["student"], "12", null, "khac", 0, false);
  assert.deepEqual(items.filter((i) => i.tablet === true).map((i) => i.key), ["tong-quan", "lich-hoc", "bai-tap", "khoa-hoc", "ho-so"]);
});

test("Tài liệu: vai và khu chưa có khung 768 (staff, quản trị, học viên kiêm staff) KHÔNG mang cờ tablet — vẫn ☰ ở 768", () => {
  const coTablet = (roles: readonly string[], workspace: "giang-vien" | "quan-tri" | "khac") =>
    navItemsFor(roles, "12", null, workspace, 0, true).some((i) => i.tablet === true);
  assert.equal(coTablet(["trainer"], "giang-vien"), false);
  assert.equal(coTablet(["academic_admin"], "quan-tri"), false);
  assert.equal(coTablet(["mentor"], "khac"), false);
  assert.equal(coTablet(["student", "trainer"], "khac"), false);
  assert.equal(coTablet(["student", "academic_admin"], "khac"), false);
});

test("menu ☰: \"Bài của tôi\" liền sau \"Tài liệu\" ở mọi khu khi có quyền thư viện; không có \"Tài liệu\" thì không có \"Bài của tôi\"; không lọt vào sidebar hay thanh dưới", () => {
  const menu = (roles: readonly string[], workspace: "giang-vien" | "quan-tri" | "khac", coQuyen: boolean) =>
    menuTaiKhoanItems(navItemsFor(roles, "12", null, workspace, 0, coQuyen)).map((i) => i.key);
  assert.deepEqual(menu(["student"], "khac", true), ["khoa-hoc", "tai-lieu", "bai-cua-toi", "ho-so"]);
  assert.deepEqual(menu(["trainer"], "giang-vien", true), ["hoc-vien", "tai-lieu", "bai-cua-toi", "ho-so"]);
  assert.deepEqual(menu(["academic_admin"], "quan-tri", true), ["tai-lieu", "bai-cua-toi", "ho-so"]);
  for (const [roles, workspace] of [[["student"], "khac"], [["trainer"], "giang-vien"], [["academic_admin"], "quan-tri"]] as const) {
    assert.ok(!menu(roles, workspace, false).includes("bai-cua-toi"), `${roles.join("+")}/${workspace}: cờ false ⇒ ẩn`);
    assert.ok(!navItemsFor(roles, "12", null, workspace, 0, true).some((i) => i.key === "bai-cua-toi"), `${roles.join("+")}/${workspace}: không nằm trong sidebar/thanh dưới`);
  }
  const muc = menuTaiKhoanItems(navItemsFor(["student"], "12", null, "khac", 0, true)).find((i) => i.key === "bai-cua-toi")!;
  assert.equal(muc.href, "/tai-lieu/cua-toi");
  assert.equal(muc.label, "Bài của tôi");
  assert.equal(muc.icon, "pen-line");
});

test("\"Bài của tôi\" đứng đúng ở /tai-lieu/cua-toi (và trang con)", () => {
  const muc = menuTaiKhoanItems(navItemsFor(["student"], "12", null, "khac", 0, true)).find((i) => i.key === "bai-cua-toi")!;
  assert.equal(isNavItemActive(muc, "/tai-lieu/cua-toi", null), true);
  assert.equal(isNavItemActive(muc, "/tai-lieu", null), false);
  assert.equal(isNavItemActive(muc, "/tai-lieu/viet", null), false);
});
