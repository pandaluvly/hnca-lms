import assert from "node:assert/strict";
import { test } from "node:test";
import { cungNgayTheoMuiGio, formatDateOnly, formatDungLuong, formatMinutes, formatScore, formatSessionDay, formatSessionWhen, providerSuffix } from "./format.js";

const TZ = "Asia/Ho_Chi_Minh";

// --- providerSuffix (SPEC-web-ui §4.4: "nhãn theo meeting_provider") -------

test("provider null hoặc rỗng -> KHÔNG có hậu tố (không hứa thứ chưa biết)", () => {
  assert.equal(providerSuffix(null), "");
  assert.equal(providerSuffix(""), "");
  assert.equal(providerSuffix("   "), "");
});

test("provider đã biết -> tên đẹp", () => {
  assert.equal(providerSuffix("zoom"), " (Zoom)");
  assert.equal(providerSuffix("ZOOM"), " (Zoom)");
  assert.equal(providerSuffix("google_meet"), " (Google Meet)");
});

test("provider LẠ -> hiện NGUYÊN VĂN, không nuốt thành tên quen", () => {
  // `meeting_provider` là TEXT tự do trong DB (không CHECK constraint). Nuốt giá
  // trị lạ thành "Zoom" là nói dối; bỏ trống là giấu mất thông tin.
  assert.equal(providerSuffix("jitsi"), " (jitsi)");
});

// --- formatMinutes (đếm theo PHÚT, DESIGN-TOKENS §6) ----------------------

test("dưới 60 phút -> chỉ phút", () => {
  assert.equal(formatMinutes(28), "28 phút");
  assert.equal(formatMinutes(59), "59 phút");
});

test("tròn giờ -> KHÔNG kèm '0 phút'", () => {
  assert.equal(formatMinutes(60), "1 giờ");
  assert.equal(formatMinutes(120), "2 giờ");
});

test("giờ lẻ phút", () => {
  assert.equal(formatMinutes(65), "1 giờ 5 phút");
});

// --- múi giờ CỦA LỚP, không phải của máy ----------------------------------

test("giờ hiện theo timezone của lớp, không theo máy", async () => {
  const { formatTime } = await import("./format.js");
  // 13:00Z = 20:00 giờ VN. Nếu code rơi về múi giờ máy thì con số này đổi.
  assert.equal(formatTime("2026-09-14T13:00:00.000Z", TZ), "20:00");
  assert.equal(formatTime("2026-09-14T13:00:00.000Z", "UTC"), "13:00");
});

// --- formatScore (QA 03/10: điểm nguyên hiện "9" chứ không "9.00") ----------

test("điểm: bỏ số 0 vô nghĩa ở phần lẻ, giữ phần lẻ có nghĩa — cả dải NUMERIC(4,2)", () => {
  const ca: Array<[string, string]> = [
    ["9.00", "9"],
    ["9.0", "9"],
    ["9", "9"],
    ["0.00", "0"],
    ["10.00", "10"],
    ["99.99", "99.99"],
    ["8.50", "8.5"],
    ["8.5", "8.5"],
    ["8.05", "8.05"],
    ["8.25", "8.25"],
    ["0.50", "0.5"],
    ["10.", "10"],
  ];
  for (const [vao, ra] of ca) assert.equal(formatScore(vao), ra, vao);
});

test("điểm: chuỗi không phải số thập phân ⇒ trả nguyên văn, không đoán", () => {
  for (const vao of ["", "abc", "1e2", "-1.00", " 9.00", "9,5"]) assert.equal(formatScore(vao), vao, JSON.stringify(vao));
});

// --- formatDateOnly (ngày khai giảng của lớp) -------------------------------

test("ngày thuần YYYY-MM-DD -> dd/mm/yyyy, không lệch ngày theo múi giờ máy", () => {
  assert.equal(formatDateOnly("2026-09-01"), "01/09/2026");
  assert.equal(formatDateOnly("2026-12-31"), "31/12/2026");
});

test("chuỗi có phần giờ vẫn lấy phần ngày; chuỗi lạ giữ nguyên", () => {
  assert.equal(formatDateOnly("2026-09-01T00:00:00.000Z"), "01/09/2026");
  assert.equal(formatDateOnly("sắp khai giảng"), "sắp khai giảng");
});

// --- formatSessionWhen (SPEC-giao-dien-phase1 §2.2) --------------------------

const NOW_2026 = new Date("2026-10-20T03:00:00.000Z");

test("buổi thường: 'T7, 24/10 · 19:30 – 22:30', không năm, không múi giờ", () => {
  assert.equal(formatSessionWhen("2026-10-24T12:30:00.000Z", "2026-10-24T15:30:00.000Z", TZ, NOW_2026), "T7, 24/10 · 19:30 – 22:30");
});

test("Chủ nhật viết CN, các thứ khác T2…T7", () => {
  assert.equal(formatSessionWhen("2026-10-25T12:30:00.000Z", "2026-10-25T15:30:00.000Z", TZ, NOW_2026), "CN, 25/10 · 19:30 – 22:30");
  const thu = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
  thu.forEach((nhan, i) => {
    const ngay = `2026-10-${String(19 + i).padStart(2, "0")}`;
    assert.equal(formatSessionWhen(`${ngay}T12:30:00.000Z`, `${ngay}T15:30:00.000Z`, TZ, NOW_2026).split(",")[0], nhan, ngay);
  });
});

test("khác năm của now (theo múi giờ lớp) ⇒ thêm năm sau dd/MM", () => {
  assert.equal(formatSessionWhen("2027-10-23T12:30:00.000Z", "2027-10-23T15:30:00.000Z", TZ, NOW_2026), "T7, 23/10/2027 · 19:30 – 22:30");
  assert.equal(formatSessionWhen("2025-10-25T12:30:00.000Z", "2025-10-25T15:30:00.000Z", TZ, NOW_2026), "T7, 25/10/2025 · 19:30 – 22:30");
});

test("buổi qua nửa đêm UTC: ngày và thứ theo giờ lớp, không theo UTC", () => {
  // 18:00Z ngày 24/10 = 01:00 ngày 25/10 giờ Việt Nam (Chủ nhật).
  assert.equal(formatSessionWhen("2026-10-24T18:00:00.000Z", "2026-10-24T20:00:00.000Z", TZ, NOW_2026), "CN, 25/10 · 01:00 – 03:00");
});

test("năm so theo múi giờ lớp: now còn 31/12 UTC nhưng đã sang 2027 giờ Việt Nam", () => {
  const now = new Date("2026-12-31T20:00:00.000Z");
  assert.equal(formatSessionWhen("2027-01-05T12:30:00.000Z", "2027-01-05T15:30:00.000Z", TZ, now), "T3, 05/01 · 19:30 – 22:30");
  assert.equal(formatSessionWhen("2026-12-31T12:30:00.000Z", "2026-12-31T15:30:00.000Z", TZ, now), "T5, 31/12/2026 · 19:30 – 22:30");
});

test("formatSessionDay: phần ngày của formatSessionWhen — 'T6, 30/10', thêm năm khi khác năm của now (theo múi giờ lớp)", () => {
  const batDau = "2026-10-30T12:30:00.000Z";
  const ketThuc = "2026-10-30T15:30:00.000Z";
  assert.equal(formatSessionDay(batDau, TZ, new Date("2026-10-24T00:00:00.000Z")), "T6, 30/10");
  assert.equal(formatSessionDay(batDau, TZ, new Date("2027-01-02T00:00:00.000Z")), "T6, 30/10/2026");
  assert.equal(formatSessionWhen(batDau, ketThuc, TZ, new Date("2026-10-24T00:00:00.000Z")), `${formatSessionDay(batDau, TZ, new Date("2026-10-24T00:00:00.000Z"))} · 19:30 – 22:30`);
});

test("cungNgayTheoMuiGio: so ngày theo múi giờ của lớp, không theo UTC", () => {
  // 23:30 UTC ngày 10 là 06:30 ngày 11 giờ Việt Nam.
  assert.equal(cungNgayTheoMuiGio("2026-11-10T23:30:00.000Z", "2026-11-11T10:00:00.000Z", TZ), true);
  assert.equal(cungNgayTheoMuiGio("2026-11-10T23:30:00.000Z", "2026-11-10T10:00:00.000Z", TZ), false);
  assert.equal(cungNgayTheoMuiGio("2026-11-10T15:00:00.000Z", "2027-11-10T15:00:00.000Z", TZ), false, "cùng ngày/tháng khác năm là khác ngày");
});

test("formatDungLuong: số + cách + đơn vị, dấu phẩy thập phân, bậc 1024, từ 10 trở lên làm tròn nguyên", () => {
  assert.equal(formatDungLuong(0), "0 B");
  assert.equal(formatDungLuong(38), "38 B");
  assert.equal(formatDungLuong(512 * 1024), "512 KB");
  assert.equal(formatDungLuong(84 * 1024 * 1024), "84 MB");
  assert.equal(formatDungLuong(2.4 * 1024 * 1024), "2,4 MB");
  assert.equal(formatDungLuong(8 * 1024 * 1024), "8 MB", "bỏ ',0' khi số tròn");
  assert.equal(formatDungLuong(1.5 * 1024 ** 3), "1,5 GB");
});

test("formatDungLuong: làm tròn không bao giờ hiện '1024 KB'; giá trị hỏng ⇒ chuỗi rỗng", () => {
  assert.equal(formatDungLuong(1024 * 1024 - 1), "1 MB");
  assert.equal(formatDungLuong(-1), "");
  assert.equal(formatDungLuong(Number.NaN), "");
});
