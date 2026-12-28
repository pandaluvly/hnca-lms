/**
 * `/lop-cua-toi/[cohortId]/buoi/[sessionId]` — các chỉnh nhỏ của QA 03/10: hạn nộp của bài đã Đạt
 * không tô màu cảnh báo, buổi chưa mở nhắc lúc link vào lớp hiện, icon học liệu theo loại link.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { formatSessionWhen } from "../../../lib/format.js";
import SessionDetailPage from "./[cohortId]/buoi/[sessionId]/page.js";

const TZ = "Asia/Ho_Chi_Minh";
let deliveryMode = "live";
let cohortTimeZone = TZ;
const ME = { id: 1, email: "hocvien@example.test", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] };

function enrollment() {
  return {
    id: 1,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: 12,
      code: "K01",
      title: "HNCA Nâng Cao K01",
      status: "in_progress",
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: cohortTimeZone,
      course: { id: 1, slug: "hnca", title: "HNCA" },
    },
    progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 4, assignments_passed: 3 },
  };
}

function detail(over: Record<string, unknown> = {}) {
  return {
    id: 9,
    cohort: { id: 12, code: "K12", title: "HNCA Nâng Cao K12" },
    session_date: "2026-09-14T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2026-09-14T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id: 9, order_index: 5, title: "Prompt nâng cao", description: "Mô tả" },
    assignment_deadline: "2026-09-20T17:00:00.000Z",
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    resources: [],
    assignment: { id: 501, title: "Bài về nhà", prompt_markdown: "Đề", max_attempts: 3, deadline: "2026-09-20T17:00:00.000Z" },
    recording: null,
    video: null,
    location: null,
    ...over,
  };
}

function summary(latestStatus: string | null) {
  return {
    assignment_id: 501,
    title: "Bài về nhà",
    max_attempts: 3,
    cohort_id: 12,
    session_id: 9,
    deadline: "2026-09-20T17:00:00.000Z",
    is_overdue: false,
    latest_submission:
      latestStatus === null
        ? null
        : { id: 1, attempt_no: 1, status: latestStatus, submitted_at: "2026-09-15T10:00:00.000Z", is_late: false },
    attempts_used: latestStatus === null ? 0 : 1,
    attempts_remaining: latestStatus === null ? 3 : 2,
  };
}

type HocBuStub = unknown[] | (() => Response | Promise<Response>);

async function renderDetail(sessionDetail: unknown, r05: unknown[] = [], hocBu: HocBuStub = []) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [enrollment()] });
    if (url === "/v1/me/cohorts/12/hoc-bu") return typeof hocBu === "function" ? hocBu() : json({ success: true, data: hocBu });
    // Route xem lại bản ghi (T8): buổi chưa có bản chép sang R2 thì API trả 200 `none`, khối ghi hình rơi về hành vi cũ.
    if (/^\/v1\/me\/cohort-sessions\/\d+\/recording$/.test(url)) return json({ success: true, data: { status: "none", parts: [] } });
    if (url.startsWith("/v1/me/cohort-sessions/")) return json({ success: true, data: sessionDetail });
    if (url.startsWith("/v1/me/assignments?")) return json({ success: true, next_cursor: null, data: r05 });
    if (url === "/v1/me") return json({ success: true, data: ME });
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <SessionDetailPage params={Promise.resolve({ cohortId: "12", sessionId: "9" })} />
      </Suspense>,
    );
  });
}

/** Buổi bắt đầu sau `soGioToi` giờ (âm = đã qua), dài 2 giờ — tính theo đồng hồ test nên không thành bom hẹn giờ. */
function buoiSau(soGioToi: number): { session_date: string; end_time: string } {
  const bat = new Date(Date.now() + soGioToi * 3_600_000);
  return { session_date: bat.toISOString(), end_time: new Date(bat.getTime() + 2 * 3_600_000).toISOString() };
}

/** Dòng ngày giờ của buổi mặc định (`detail()`) theo mẫu §2.2 ở múi giờ `tz`, so với đồng hồ test. */
function gioBuoi(tz: string): string {
  return formatSessionWhen("2026-09-14T13:00:00.000Z", "2026-09-14T15:00:00.000Z", tz, new Date());
}

function dongHan(): HTMLElement {
  return screen.getByText(/^Hạn nộp bài:/);
}

test("hạn nộp: bài đã Đạt ⇒ chữ thường, không tô màu cảnh báo", async () => {
  await renderDetail(detail(), [summary("passed")]);
  await waitFor(() => assert.ok(screen.getByTestId("session-assignment-card")));
  assert.match(dongHan().className, /\btext-muted-foreground\b/);
  assert.doesNotMatch(dongHan().className, /\btext-warning-ink\b/);
  cleanup();
});

test("hạn nộp: bài chưa Đạt (chưa nộp / cần nộp lại / R-05 lỗi) ⇒ vẫn tô màu cảnh báo", async () => {
  for (const r05 of [[summary(null)], [summary("needs_revision")], []]) {
    await renderDetail(detail(), r05);
    await waitFor(() => assert.ok(screen.getByTestId("session-assignment-card")));
    assert.match(dongHan().className, /\btext-warning-ink\b/, JSON.stringify(r05));
    cleanup();
  }
});

function hangDieuKien(ten: string | RegExp): HTMLElement {
  const the = screen.getByRole("region", { name: "Để hoàn thành buổi này" });
  return within(the).getByText(ten).closest("li")!;
}

test("điều kiện hoàn thành: mỗi điều kiện thiếu một hàng 'Chưa' (map enum từ API); đã completed ⇒ một hàng 'Đã xong'; không còn dòng 'Còn:'", async () => {
  await renderDetail(detail({ lesson_progress: { status: "in_progress", missing: ["video", "submission"] } }));
  await waitFor(() => assert.ok(screen.getByRole("region", { name: "Để hoàn thành buổi này" })));
  assert.equal(within(hangDieuKien("Điểm danh buổi học")).getByText("Chưa").textContent, "Chưa");
  assert.equal(within(hangDieuKien("Nộp bài")).getByText("Chưa").textContent, "Chưa");
  assert.equal(screen.queryAllByText(/xem hết video/i).length, 0, "lớp live: khoá video của API là điểm danh");
  assert.equal(screen.queryAllByText(/^Còn:/).length, 0);
  assert.equal(screen.queryAllByText("Đã xong").length, 0, "không bịa hàng 'Đã xong' cho điều kiện mà API không nói đã đạt");
  cleanup();

  deliveryMode = "self_paced";
  try {
    await renderDetail(detail({ lesson_progress: { status: "in_progress", missing: ["video", "submission"] } }));
    await waitFor(() => assert.ok(screen.getByText("Xem hết video")));
    assert.ok(screen.getByText("Nộp bài"));
    assert.equal(screen.queryAllByText(/điểm danh/i).length, 0);
  } finally {
    deliveryMode = "live";
    cleanup();
  }

  await renderDetail(detail({ lesson_progress: { status: "in_progress", missing: ["passed"] } }));
  await waitFor(() => assert.ok(screen.getByText("Bài nộp được chấm đạt")));
  cleanup();

  await renderDetail(detail({ lesson_progress: { status: "not_started", missing: ["manual"] } }));
  await waitFor(() => assert.ok(screen.getByText("Giảng viên xác nhận")));
  cleanup();

  await renderDetail(detail({ lesson_progress: { status: "completed", missing: [] } }));
  await waitFor(() => assert.ok(screen.getByRole("region", { name: "Để hoàn thành buổi này" })));
  assert.equal(within(hangDieuKien("Hoàn thành buổi học")).getByText("Đã xong").textContent, "Đã xong");
  assert.equal(screen.queryAllByText("Chưa").length, 0);
  cleanup();

  await renderDetail(detail({ lesson_progress: { status: "in_progress", missing: [] } }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học liệu" })));
  assert.ok(screen.queryByRole("region", { name: "Để hoàn thành buổi này" }) === null, "chưa xong mà không có điều kiện thiếu ⇒ không vẽ thẻ");
  cleanup();
});

test("buổi chưa mở, học online ⇒ nút 'Vào lớp học' tắt + nhắc link vào lớp hiện khoảng 60 phút trước giờ học", async () => {
  await renderDetail(detail({ ...buoiSau(48), is_released: false, assignment: null }));
  await waitFor(() => assert.ok(screen.getByText(/Link vào lớp sẽ hiện ở trang Tổng quan và Lịch học khi lớp mở, khoảng 60 phút trước giờ học\./)));
  assert.ok(screen.getByText(/Nội dung buổi học sẽ hiện khi lớp mở buổi này\./));
  const nut = screen.getByRole("button", { name: "Vào lớp học" }) as HTMLButtonElement;
  assert.equal(nut.getAttribute("aria-disabled"), "true");
  assert.equal(nut.disabled, false, "aria-disabled, không phải disabled: còn nhận focus để đọc lý do");
  assert.equal(nut.getAttribute("aria-describedby"), screen.getByText(/Link vào lớp sẽ hiện ở trang Tổng quan/).id);
  assert.equal(screen.queryAllByRole("link", { name: /Vào lớp học/ }).length, 0, "không dựng <a> từ link rỗng");
  cleanup();
});

test("buổi chưa mở có địa điểm ⇒ không hứa link vào lớp; buổi đã mở ⇒ không nhắc", async () => {
  await renderDetail(
    detail({ is_released: false, assignment: null, location: { name: "Cơ sở 1", address: "123 Đường A", map_url: null } }),
  );
  await waitFor(() => assert.ok(screen.getByText(/Nội dung buổi học sẽ hiện khi lớp mở buổi này\./)));
  assert.equal(screen.queryAllByText(/Link vào lớp sẽ hiện/).length, 0);
  cleanup();

  await renderDetail(detail({ assignment: null }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học liệu" })));
  assert.equal(screen.queryAllByText(/Link vào lớp sẽ hiện/).length, 0);
  cleanup();
});

test("học liệu: link ngoài dùng icon link ngoài, file tải xuống dùng icon tài liệu", async () => {
  await renderDetail(
    detail({
      assignment: null,
      resources: [
        { id: 1, title: "Slide buổi 5", resource_type: "file", file_size_bytes: 1000, download_url: "https://r2.example/slide.pdf", expires_at: "2026-09-14T14:00:00.000Z" },
        { id: 2, title: "Bài đọc thêm", resource_type: "external_link", file_size_bytes: null, external_url: "https://example.com/doc" },
      ],
    }),
  );
  await waitFor(() => assert.ok(screen.getByText("Bài đọc thêm")));
  const taiXuong = within(screen.getByText("Slide buổi 5").closest("li")!).getByRole("link", { name: "Tải xuống" });
  const moLink = within(screen.getByText("Bài đọc thêm").closest("li")!).getByRole("link", { name: "Mở liên kết" });
  assert.equal(taiXuong.querySelector("svg")?.classList.contains("lucide-file-text"), true);
  assert.equal(moLink.querySelector("svg")?.classList.contains("lucide-external-link"), true);
  cleanup();
});

test("buổi đã kết thúc chưa có ghi hình ⇒ câu tiếng Việt, không còn chữ 'Recording'", async () => {
  await renderDetail(detail({ assignment: null, end_time: "2020-01-01T02:00:00.000Z", session_date: "2020-01-01T00:00:00.000Z" }));
  await waitFor(() => assert.ok(screen.getByText("Ghi hình buổi học sẽ có sau khi giảng viên cập nhật.")));
  assert.doesNotMatch(screen.getByRole("main").textContent ?? "", /Recording/);
  cleanup();
});

test("buổi học bù: giờ hiện theo múi giờ của lớp chứa buổi bù, buổi của chính lớp vẫn theo múi giờ lớp mình", async () => {
  const hocBu = [
    {
      id: "7",
      buoi_goc: { so_thu_tu: 2, ten_buoi: "Prompt cơ bản" },
      buoi_bu: { id: 9, session_date: "2026-09-14T13:00:00.000Z", duration_minutes: 120, end_time: "2026-09-14T15:00:00.000Z", timezone: "Asia/Tokyo" },
    },
  ];
  await renderDetail(detail({ assignment: null }), [], hocBu);
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Buổi 5 · Prompt nâng cao" })));
  assert.ok(screen.getByText(gioBuoi("Asia/Tokyo")), "13:00Z = 22:00 Tokyo, không phải 20:00 Việt Nam");
  assert.ok(screen.getByText("Tất cả giờ theo Asia/Tokyo."));
  cleanup();

  await renderDetail(detail({ assignment: null }), [], [{ ...hocBu[0]!, buoi_bu: { ...hocBu[0]!.buoi_bu, id: 10 } }]);
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Buổi 5 · Prompt nâng cao" })));
  assert.ok(screen.getByText(gioBuoi(TZ)));
  assert.ok(screen.getByText("Tất cả giờ theo Giờ Việt Nam (GMT+7)."));
  cleanup();
});

test("lịch học bù không tải được (500 / mạng / sai shape) ⇒ không hiện giờ theo lớp gốc, có thông báo lỗi và nút tải lại; tải lại được thì hiện giờ lớp chứa buổi bù", async () => {
  const tokyo = [
    {
      id: "7",
      buoi_goc: { so_thu_tu: 2, ten_buoi: "Prompt cơ bản" },
      buoi_bu: { id: 9, session_date: "2026-09-14T13:00:00.000Z", duration_minutes: 120, end_time: "2026-09-14T15:00:00.000Z", timezone: "Asia/Tokyo" },
    },
  ];
  const failures: Array<[string, () => Response | Promise<Response>]> = [
    ["500", () => new Response(JSON.stringify({ success: false, error: { code: "INTERNAL_ERROR", message: "x", details: null, correlation_id: "c" } }), { status: 500, headers: { "Content-Type": "application/json" } })],
    ["mạng", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["sai shape", () => new Response(JSON.stringify({ success: true, data: [{ id: "7" }] }), { headers: { "Content-Type": "application/json" } })],
  ];
  for (const [label, failing] of failures) {
    let broken = true;
    await renderDetail(detail({ assignment: null }), [], () => (broken ? failing() : new Response(JSON.stringify({ success: true, data: tokyo }), { headers: { "Content-Type": "application/json" } })));
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Buổi 5 · Prompt nâng cao" })), undefined);
    assert.ok(screen.getByRole("alert").textContent?.includes("Chưa tải được giờ của buổi này"), label);
    assert.equal(screen.queryByText(/14\/09/), null, `${label}: không hiện giờ/ngày theo lớp gốc`);
    assert.equal(screen.queryByText(/20:00/), null, `${label}: không hiện 20:00 giờ Việt Nam`);
    broken = false;
    await act(async () => { screen.getByRole("button", { name: "Tải lại giờ buổi học" }).click(); });
    await waitFor(() => assert.ok(screen.getByText(gioBuoi("Asia/Tokyo"))));
    assert.ok(screen.queryByRole("alert") === null, "không có thông báo lỗi");
    cleanup();
  }
});

test("lịch học bù lỗi + buổi CÓ bài tập ⇒ vẫn thấy thẻ bài tập và nút làm bài, không thấy giờ buổi đoán theo lớp gốc; lớp tự học còn hạn gợi ý", async () => {
  const failing = () => new Response("{}", { status: 500, headers: { "Content-Type": "application/json" } });
  for (const mode of ["live", "self_paced"]) {
    deliveryMode = mode;
    cohortTimeZone = "Asia/Tokyo";
    try {
      await renderDetail(detail(), [summary(null)], failing);
      await waitFor(() => assert.ok(screen.getByTestId("session-assignment-card")), undefined);
      assert.equal(screen.getByRole("link", { name: "Làm bài" }).getAttribute("href"), "/lop-cua-toi/12/bai-tap/501", mode);
      if (mode === "live") {
        assert.ok(screen.getByRole("alert").textContent?.includes("Chưa tải được giờ của buổi này"));
        assert.equal(screen.queryByText(/14\/09/), null, "không hiện ngày theo lớp gốc");
        assert.ok(screen.getByText("Hạn nộp bài: 02:00 · Thứ Hai, 21/09/2026"), "hạn nộp theo múi giờ lớp ghi danh (Tokyo), không phụ thuộc lịch học bù");
      } else {
        assert.ok(screen.getByText(/^Hạn gợi ý:/), "lớp tự học vẫn có hạn gợi ý theo múi giờ lớp mình");
      }
    } finally {
      deliveryMode = "live";
      cohortTimeZone = TZ;
      cleanup();
    }
  }
});

const CAU_GHI_HINH = /Buổi học trực tuyến được ghi hình để học viên xem lại\. Tiếng trong buổi được chuyển thành chữ làm phụ đề, có dùng dịch vụ AI bên ngoài\./;

test("câu báo ghi hình: buổi online (chưa mở và đã mở) có câu báo kèm link chính sách; buổi chỉ học tại chỗ và lớp tự học thì không", async () => {
  for (const over of [{ is_released: false, assignment: null }, { assignment: null }, { assignment: null, location: { name: "Cơ sở 1", address: "123 Đường A", map_url: null }, meeting_url: "https://zoom.us/j/1" }]) {
    await renderDetail(detail(over));
    const cau = await waitFor(() => screen.getByText(CAU_GHI_HINH));
    const the = cau.closest("section")!;
    assert.ok(within(the).getByRole("heading", { level: 2, name: "Ghi hình và phụ đề" }));
    const link = within(the).getByRole("link", { name: /Chính sách quyền riêng tư/ });
    assert.equal(link.getAttribute("href"), "/chinh-sach-quyen-rieng-tu#ghi-hinh", JSON.stringify(over));
    cleanup();
  }

  await renderDetail(detail({ assignment: null, location: { name: "Cơ sở 1", address: "123 Đường A", map_url: null } }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học liệu" })));
  assert.equal(screen.queryAllByText(CAU_GHI_HINH).length, 0, "buổi chỉ học tại chỗ");
  cleanup();

  deliveryMode = "self_paced";
  try {
    await renderDetail(detail({ assignment: null }));
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học liệu" })));
    assert.equal(screen.queryAllByText(CAU_GHI_HINH).length, 0, "lớp tự học");
  } finally {
    deliveryMode = "live";
    cleanup();
  }
});

// --- P1-C: thẻ đầu trang, thẻ "Vào lớp", múi giờ một lần (SPEC-giao-dien-phase1 §5.2) ---

const MAU_NGAY_GIO = /^(T[2-7]|CN), \d{2}\/\d{2}(\/\d{4})? · \d{2}:\d{2} – \d{2}:\d{2}$/;

function theNoiBat(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-variant="noi-bat"]'));
}

test("thẻ đầu trang: h1 'Buổi N' không lặp, eyebrow tên lớp, quay lại Lịch học, chip trạng thái, ngày giờ §2.2", async () => {
  await renderDetail(detail({ ...buoiSau(48), is_released: false, assignment: null, lesson: { id: 9, order_index: 1, title: "Buổi 1", description: null } }));
  const h1 = await waitFor(() => screen.getByRole("heading", { level: 1 }));
  assert.equal(h1.textContent, "Buổi 1", "tên buổi đã mở đầu bằng 'Buổi 1' thì không thêm tiền tố lần nữa");
  const the = h1.closest("section")!;
  assert.ok(within(the).getByText("HNCA Nâng Cao K01"), "eyebrow là tên lớp");
  assert.equal(within(the).getByRole("link", { name: /Lịch học/ }).getAttribute("href"), "/lop-cua-toi/12/lich-hoc");
  assert.equal(within(the).getByText("Chưa mở").textContent, "Chưa mở");
  assert.match(within(the).getByText(MAU_NGAY_GIO).textContent ?? "", MAU_NGAY_GIO);
  assert.equal(screen.getAllByRole("heading", { level: 1 }).length, 1);
  cleanup();

  await renderDetail(detail({ ...buoiSau(48), assignment: null }));
  await waitFor(() => assert.equal(screen.getByRole("heading", { level: 1 }).textContent, "Buổi 5 · Prompt nâng cao"));
  cleanup();
});

test("ngày giờ buổi theo mẫu §2.2, có năm khi khác năm hiện tại; câu múi giờ đúng một lần trên cả màn", async () => {
  await renderDetail(detail({ session_date: "2020-01-04T13:00:00.000Z", end_time: "2020-01-04T15:00:00.000Z" }));
  const dong = await waitFor(() => screen.getByText(MAU_NGAY_GIO));
  assert.equal(dong.textContent, "T7, 04/01/2020 · 20:00 – 22:00");
  assert.equal(screen.getAllByText(/Tất cả giờ theo/).length, 1, "một câu múi giờ cho cả màn, kể cả khi có hạn nộp bài");
  assert.ok(screen.getByText("Tất cả giờ theo Giờ Việt Nam (GMT+7)."));
  assert.equal(screen.queryAllByText(/· Giờ Việt Nam/).length, 0, "không còn đuôi múi giờ ở từng dòng");
  cleanup();
});

test("thẻ 'Vào lớp': đúng một Card Nổi bật khi buổi chưa qua; buổi đã qua hoặc đã huỷ ⇒ Card Thường, không nút", async () => {
  const online = { is_released: true, assignment: null, meeting_url: "https://zoom.us/j/1", meeting_provider: "zoom", meeting_passcode: "abc123" };
  await renderDetail(detail({ ...buoiSau(1), ...online }));
  await waitFor(() => assert.ok(screen.getByRole("link", { name: "Vào lớp học (Zoom)" })));
  assert.equal(theNoiBat().length, 1);
  const the = screen.getByRole("heading", { level: 2, name: "Học trực tuyến" }).closest("section")!;
  assert.equal(the.getAttribute("data-variant"), "noi-bat");
  assert.ok(within(the).getByText("Vào lớp"), "eyebrow");
  assert.equal(within(the).getByRole("link", { name: "Vào lớp học (Zoom)" }).getAttribute("href"), "https://zoom.us/j/1");
  assert.ok(within(the).getByText("abc123"));
  cleanup();

  for (const [ten, over] of [
    ["đã qua", buoiSau(-24)],
    ["đã huỷ", { ...buoiSau(24), status: "cancelled" }],
  ] as const) {
    await renderDetail(detail({ ...over, ...online }));
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 2, name: "Học trực tuyến" })));
    assert.equal(theNoiBat().length, 0, `${ten}: không có thẻ Nổi bật`);
    const thuong = screen.getByRole("heading", { level: 2, name: "Học trực tuyến" }).closest("section")!;
    assert.equal(thuong.getAttribute("data-variant"), "thuong", ten);
    assert.equal(within(thuong).queryAllByRole("link").length + within(thuong).queryAllByRole("button").length, 0, `${ten}: không nút`);
    cleanup();
  }
});

test("thẻ 'Vào lớp': buổi chỉ học tại chỗ ⇒ 'Học tại lớp' + địa điểm, không nút vào phòng; buổi tự học ⇒ không có thẻ", async () => {
  await renderDetail(detail({ ...buoiSau(5), assignment: null, location: { name: "Cơ sở 1", address: "123 Đường A", map_url: null } }));
  const the = (await waitFor(() => screen.getByRole("heading", { level: 2, name: "Học tại lớp" }))).closest("section")!;
  assert.ok(within(the).getByText("Cơ sở 1"));
  assert.equal(within(the).queryAllByRole("button").length, 0);
  assert.equal(the.getAttribute("data-variant"), "noi-bat");
  cleanup();

  deliveryMode = "self_paced";
  try {
    await renderDetail(detail({ ...buoiSau(5), assignment: null }));
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học liệu" })));
    assert.equal(theNoiBat().length, 0);
    assert.equal(screen.queryAllByText("Vào lớp").length, 0);
  } finally {
    deliveryMode = "live";
    cleanup();
  }
});

test("'Nội dung buổi': chưa mở ⇒ EmptyState 'Nội dung chưa mở'; đã mở ⇒ mô tả của buổi", async () => {
  await renderDetail(detail({ ...buoiSau(48), is_released: false, assignment: null }));
  const the = (await waitFor(() => screen.getByRole("heading", { level: 2, name: "Nội dung buổi" }))).closest("section")!;
  assert.ok(within(the).getByText("Nội dung chưa mở"));
  assert.ok(within(the).getByText("Nội dung buổi học sẽ hiện khi lớp mở buổi này."));
  cleanup();

  await renderDetail(detail({ assignment: null }));
  const daMo = (await waitFor(() => screen.getByRole("heading", { level: 2, name: "Nội dung buổi" }))).closest("section")!;
  assert.ok(within(daMo).getByText("Mô tả"));
  assert.equal(within(daMo).queryAllByText("Nội dung chưa mở").length, 0);
  cleanup();
});

test("thứ tự thẻ theo §5.2: đầu trang → Vào lớp → Để hoàn thành → Nội dung buổi → Ghi hình và phụ đề; mọi chữ nằm trong thẻ", async () => {
  await renderDetail(detail({ ...buoiSau(48), is_released: false, assignment: null, assignment_deadline: null }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
  const main = screen.getByRole("main");
  const tieuDe = Array.from(main.querySelectorAll("h1, h2")).map((h) => h.textContent);
  assert.deepEqual(tieuDe, ["Buổi 5 · Prompt nâng cao", "Học trực tuyến", "Để hoàn thành buổi này", "Nội dung buổi", "Ghi hình và phụ đề"]);
  const conTrucTiep = Array.from(main.children).filter((c) => c.tagName !== "SECTION" && c.tagName !== "DIV");
  assert.equal(conTrucTiep.length, 0, "main chỉ chứa thẻ, không chữ/phần tử trần");
  assert.ok(Array.from(main.children).every((c) => c.getAttribute("data-variant") !== null), "mỗi con trực tiếp của main là một Card");
  cleanup();
});

// ── Ghi hình đặt lên đầu trang với buổi đã kết thúc ─────────────────────────

function viTri(ten: string): Element {
  return screen.getByRole("region", { name: ten });
}

test("buổi đã kết thúc: khối 'Ghi hình buổi học' (mốc #ghi-hinh) nằm trước 'Nội dung buổi' và 'Học liệu'", async () => {
  await renderDetail(detail({ ...buoiSau(-5) }));
  await waitFor(() => assert.ok(screen.getByRole("region", { name: "Ghi hình buổi học" })));
  const ghiHinh = viTri("Ghi hình buổi học");
  assert.equal(ghiHinh.id, "ghi-hinh");
  for (const sau of ["Nội dung buổi", "Học liệu"]) {
    assert.ok(
      ghiHinh.compareDocumentPosition(viTri(sau)) & Node.DOCUMENT_POSITION_FOLLOWING,
      `"Ghi hình buổi học" phải đứng trước "${sau}"`,
    );
  }
  cleanup();
});

test("buổi đang diễn ra chưa hết giờ (status 'live' hoặc 'completed' nhưng end_time còn ở tương lai): nút vào phòng vẫn hiện, chưa có khối ghi hình", async () => {
  const online = { is_released: true, assignment: null, meeting_url: "https://zoom.us/j/1", meeting_provider: "zoom", meeting_passcode: "abc123" };
  for (const status of ["live", "completed"]) {
    await renderDetail(detail({ ...buoiSau(-1), ...online, status }));
    await waitFor(() => assert.ok(screen.getByRole("link", { name: "Vào lớp học (Zoom)" })), undefined);
    assert.equal(screen.queryAllByRole("region", { name: "Ghi hình buổi học" }).length, 0, status);
    cleanup();
  }
});

test("buổi đang diễn ra (chưa ai kết thúc): chưa có khối ghi hình", async () => {
  await renderDetail(detail({ ...buoiSau(-1) }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
  assert.equal(screen.queryAllByRole("region", { name: "Ghi hình buổi học" }).length, 0);
  cleanup();
});

/** Thay `scrollIntoView` (jsdom không có) bằng bộ ghi lại phần tử được cuộn tới. */
function ghiLaiCuon(): { daCuon: Element[]; khoiPhuc: () => void } {
  const daCuon: Element[] = [];
  const proto = Element.prototype as { scrollIntoView?: unknown };
  const cu = proto.scrollIntoView;
  proto.scrollIntoView = function (this: Element) {
    daCuon.push(this);
  };
  return {
    daCuon,
    khoiPhuc: () => {
      proto.scrollIntoView = cu;
    },
  };
}

test("neo #ghi-hinh trên URL: khối ghi hình render xong thì cuộn tới đúng một lần, dù trang render lại", async () => {
  const cuon = ghiLaiCuon();
  window.location.hash = "#ghi-hinh";
  try {
    await renderDetail(detail({ ...buoiSau(-5) }));
    await waitFor(() => assert.ok(screen.getByRole("region", { name: "Ghi hình buổi học" })));
    await waitFor(() => assert.equal(cuon.daCuon.length, 1));
    assert.equal(cuon.daCuon[0]!.id, "ghi-hinh");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.equal(cuon.daCuon.length, 1, "không cuộn lần hai");
  } finally {
    window.location.hash = "";
    cuon.khoiPhuc();
    cleanup();
  }
});

test("không có neo #ghi-hinh trên URL: không tự cuộn", async () => {
  const cuon = ghiLaiCuon();
  window.location.hash = "";
  try {
    await renderDetail(detail({ ...buoiSau(-5) }));
    await waitFor(() => assert.ok(screen.getByRole("region", { name: "Ghi hình buổi học" })));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.equal(cuon.daCuon.length, 0);
  } finally {
    cuon.khoiPhuc();
    cleanup();
  }
});

test("buổi đã qua giờ nhưng bị huỷ: ghi hình không lên đầu trang (giữ chỗ sau 'Học liệu')", async () => {
  await renderDetail(detail({ ...buoiSau(-5), status: "cancelled" }));
  await waitFor(() => assert.ok(screen.getByRole("region", { name: "Ghi hình buổi học" })));
  assert.ok(viTri("Nội dung buổi").compareDocumentPosition(viTri("Ghi hình buổi học")) & Node.DOCUMENT_POSITION_FOLLOWING);
  cleanup();
});
