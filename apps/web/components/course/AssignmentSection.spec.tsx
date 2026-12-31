/**
 * `AssignmentSection` (DR D5/D6, Plan B Task 3; DR D24/D25, Plan H task H2; DR D26/D27, Plan H
 * task H3).
 *
 * Acceptance rows Task 3:
 *  - "Upload hỏng thì không nộp bài" — PUT R2 lỗi ⇒ KHÔNG gọi `POST /v1/assignments/:id/submissions`
 *    (counterexample plan nêu: "Gọi POST submissions trong `finally`"; mutation tương ứng khoá ở
 *    `lib/submit-flow.spec.ts`, đây là bản canh Ở TẦNG COMPONENT — người dùng thật sự thấy gì).
 *  - "Hết lượt thì nút tắt có lời giải thích" — cộng ca "đang có bài chờ chấm" (câu khác hẳn).
 *  - "gửi thành công ⇒ lịch sử tải lại".
 *
 * Acceptance row Task H2 ("Đề bài + chữ đã nộp hiển thị có định dạng — Chỉ thay một nơi"): cả HAI
 * chỗ (đề bài `assignment.prompt_markdown` và chữ đã nộp `submission_text` trong lịch sử) phải qua
 * ĐÚNG bộ hiển thị `FormattedText` (`components/ui/formatted-text.spec.tsx` khoá hành vi CHI TIẾT
 * của component đó; ở đây chỉ khoá "component này có ĐƯỢC GỌI ở cả hai chỗ" — counterexample thật
 * của plan: sửa một nơi, quên nơi kia).
 *
 * Acceptance rows Task H3 (dưới cùng file, phần "── H3 ───"):
 *  - Editor xuất Markdown, không HTML — payload `POST .../submissions` không bao giờ chứa `<`.
 *  - Tự lưu 2 giây, không mỗi phím; nút "Lưu nháp" lưu ngay.
 *  - Mở trang nạp nháp vào ô soạn + ô link; lưu lỗi không chặn nộp.
 *  - Khứ hồi editor → hiển thị (H2 `FormattedText`) giữ đúng cấu trúc.
 *  - Nộp thành công ⇒ ô soạn + ô link trống (server đã xoá nháp).
 *
 * `patchProseMirrorRangeRects()` (`./tiptap-test-polyfill.js`) — BẮT BUỘC cho mọi test render
 * `AssignmentSection` từ khi Task H3 thay `<textarea>` bằng TipTap: jsdom thiếu vài API hình học
 * ProseMirror gọi vô điều kiện, xem docstring ở đó.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { patchProseMirrorRangeRects } from "./tiptap-test-polyfill.js";
import {
  AssignmentSection,
  DRAFT_AUTOSAVE_DELAY_MS,
  draftAutosaveClock,
  SUBMIT_WAIT_TIMEOUT_MS,
  submitWaitClock,
} from "./AssignmentSection.js";
import { ASSIGNMENT_ENROLLMENT_NOT_ACTIVE, DRAFT_STALE_ELSEWHERE_MESSAGE } from "@/lib/messages";
import type { CohortSessionDetail } from "@/lib/schemas";

patchProseMirrorRangeRects();

const TZ = "Asia/Ho_Chi_Minh";

type AssignmentInfo = NonNullable<CohortSessionDetail["assignment"]>;

function assignment(over: Partial<AssignmentInfo> = {}): AssignmentInfo {
  return {
    id: 501,
    title: "Bài tập buổi 5",
    prompt_markdown: "Viết một đoạn văn ngắn.",
    max_attempts: 2,
    deadline: "2026-09-20T17:00:00.000Z",
    ...over,
  };
}

function submissionItem(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    attempt_no: 1,
    status: "needs_revision",
    submission_text: "bài cũ",
    external_url: null,
    files: [],
    is_late: false,
    submitted_at: "2026-09-15T10:00:00.000Z",
    review: null,
    ...over,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Nháp mặc định = KHÔNG có (`data: null`) — dùng làm phản hồi cho `GET .../draft` khi test không
 * tự khai route riêng (đa số test không cần một nháp có sẵn). */
function noDraft() {
  return { status: 200, body: { success: true, data: null } };
}

/** D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp cố định dùng xuyên suốt file test này. */
const COHORT_ID = 12;

interface Call {
  readonly url: string;
  readonly method: string;
  /** D20 — thân request đã `JSON.parse` khi có thể (để kiểm `cohort_id` được gửi đúng), `null`
   * khi thân KHÔNG phải JSON (vd `File` thô của lời gọi PUT lên "R2"). */
  readonly jsonBody: Record<string, unknown> | null;
}

/**
 * Router theo (URL, method) — R-06 (GET), nháp (GET/PUT, Task H3), upload-intents (POST) và
 * submissions (POST) là các route khác nhau, không thể xếp vào một hàng đợi tuần tự như
 * `stubSequence` (`lib/staff-api.spec.ts`).
 *
 * Thân request có thể là JSON (gọi `/v1/*`) HOẶC một `File` thô (PUT thẳng lên "R2") — chỉ `JSON.parse`
 * khi thân là chuỗi, tránh vỡ ở lời gọi PUT.
 *
 * `GET .../draft` KHÔNG BẮT BUỘC khai tay ở mỗi test (Task H3 thêm lời gọi này vào MỌI lượt dựng
 * `AssignmentSection`, `Promise.all` cùng R-06) — không có handler nào khớp thì rơi về `noDraft()`
 * (không có nháp), giữ các test Task 3/H2 cũ KHÔNG PHẢI sửa gì để biết tới route mới này.
 *
 * `respond` nhận thêm `jsonBody` (remediation finding 2) — round-trip test cần ĐỌC LẠI đúng
 * `submissionText` mà chính request POST vừa gửi lên để feed lại vào response GET lịch sử, thay vì
 * một hằng số gõ tay tách rời khỏi cái editor thật sự xuất ra.
 */
function stubRoutes(
  handlers: ReadonlyArray<{
    match: (url: string, method: string) => boolean;
    respond: (url: string, method: string, jsonBody: Record<string, unknown> | null) => { status: number; body: unknown };
  }>,
) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let jsonBody: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") {
      try {
        jsonBody = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        jsonBody = null;
      }
    }
    calls.push({ url, method, jsonBody });
    for (const h of handlers) {
      if (h.match(url, method)) {
        const r = h.respond(url, method, jsonBody);
        return json(r.body, r.status);
      }
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      const r = noDraft();
      return json(r.body, r.status);
    }
    throw new Error(`stubRoutes: không khớp route nào cho ${method} ${url}`);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function render(a: AssignmentInfo, cohortId: number = COHORT_ID) {
  await act(async () => {
    renderWithRouter(<AssignmentSection assignment={a} timezone={TZ} cohortId={cohortId} />);
  });
}

/** Ô soạn thảo (TipTap, Task H3) — tải qua `next/dynamic` (D26 "tách gói"), nên KHÔNG có sẵn ngay
 * sau `render()`; luôn chờ bằng `waitFor`, không `getByLabelText` trần. */
async function editorBox(): Promise<HTMLElement> {
  return waitFor(() => screen.getByLabelText("Nội dung bài làm"));
}

type FakeTimeoutEntry = { id: number; due: number; fn: () => void };

/**
 * Đồng hồ GIẢ dùng chung cho `draftAutosaveClock`/`submitWaitClock` (`AssignmentSection.tsx`) — thay
 * TRỰC TIẾP `setTimeout`/`clearTimeout` của đối tượng ĐƯỢC TRUYỀN VÀO (KHÔNG đụng
 * `globalThis.setTimeout`, cùng lý do `fakeCheckinClock` của `SessionCheckin.spec.tsx`: giả timer
 * toàn cục làm React treo).
 *
 * `advance(ms)` (remediation finding 3) — GHI NHỚ MỐC `due` thật của từng hẹn giờ và chỉ bắn hẹn giờ
 * nào đã TỚI mốc, theo ĐÚNG thứ tự thời gian (cùng khuôn `fakeCheckinClock.advance`,
 * `SessionCheckin.spec.tsx`) — phân biệt được "1999ms chưa tới" với "2000ms vừa tới", điều
 * `pendingCount`/bắn-hết-bất-kể-mốc của bản trước KHÔNG làm được.
 *
 * D30 — `submitWaitClock` (trần chờ nộp bài 3s) là một ĐỐI TƯỢNG RIÊNG, KHÔNG chung với
 * `draftAutosaveClock` (debounce tự lưu 2s): test khoá được HAI mốc thời gian ĐỘC LẬP mà không giả
 * mốc này lại vô tình bắn luôn hẹn giờ của mốc kia — mỗi lời gọi `fakeClock(...)` chỉ giả ĐÚNG MỘT
 * đối tượng đồng hồ được truyền vào.
 */
function fakeClock(
  clock: { setTimeout: typeof draftAutosaveClock.setTimeout; clearTimeout: typeof draftAutosaveClock.clearTimeout },
  startMs = 0,
) {
  let currentMs = startMs;
  let timers: FakeTimeoutEntry[] = [];
  let nextId = 1;
  const original = { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };
  clock.setTimeout = ((fn: () => void, ms: number) => {
    const id = nextId;
    nextId += 1;
    timers.push({ id, due: currentMs + ms, fn });
    return id as unknown as ReturnType<typeof globalThis.setTimeout>;
  }) as typeof clock.setTimeout;
  clock.clearTimeout = ((id: unknown) => {
    timers = timers.filter((t) => t.id !== id);
  }) as typeof clock.clearTimeout;
  return {
    pendingCount: () => timers.length,
    /** Cho thời gian trôi ĐÚNG `ms`, bắn TỪNG hẹn giờ đã tới mốc theo thứ tự thời gian TĂNG DẦN,
     * đưa đồng hồ tới ĐÚNG mốc của hẹn giờ đó trước khi gọi nó (một hẹn giờ tự đặt lại chính nó mà
     * đọc "hiện tại" giữa lúc đang bắn phải thấy đúng mốc THẬT của nó, không phải mốc đích cuối). */
    advance(ms: number) {
      const target = currentMs + ms;
      for (;;) {
        let ketQua: FakeTimeoutEntry | null = null;
        for (const t of timers) {
          if (t.due > target) continue;
          if (ketQua === null || t.due < ketQua.due) ketQua = t;
        }
        if (ketQua === null) break;
        timers = timers.filter((t) => t.id !== ketQua.id);
        currentMs = ketQua.due;
        ketQua.fn();
      }
      currentMs = target;
    },
    restore: () => {
      clock.setTimeout = original.setTimeout;
      clock.clearTimeout = original.clearTimeout;
    },
  };
}

function fakeDraftClock(startMs = 0) {
  return fakeClock(draftAutosaveClock, startMs);
}

/** D30 — bản giả riêng cho `submitWaitClock` (trần chờ nộp bài 3s), xem docstring `fakeClock`. */
function fakeSubmitWaitClock(startMs = 0) {
  return fakeClock(submitWaitClock, startMs);
}

// ── File picker — vùng chạm ≥44×44 + nhãn tiếng Việt (review remediation B-int-rem) ─────────

test("nhãn 'Chọn file' có min-h-11 min-w-11 (đo thật review nêu: input nguyên sinh 358×19)", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const nhan = screen.getByText("Chọn file").closest("label");
    assert.ok(nhan, "phải có thẻ <label> chứa chữ 'Chọn file'");
    // KHẲNG ĐỊNH mutation sẽ khoá — gỡ `min-h-11`/`min-w-11` khỏi className của label này làm dòng
    // dưới đỏ, không đo layout thật (jsdom không có).
    assert.match(nhan.className, /\bmin-h-11\b/, `thiếu min-h-11: "${nhan.className}"`);
    assert.match(nhan.className, /\bmin-w-11\b/, `thiếu min-w-11: "${nhan.className}"`);
  } finally {
    restore();
    cleanup();
  }
});

test("ban đầu hiện 'Chưa chọn file'; chọn file xong → hiện ĐÚNG tên file bằng tiếng Việt", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa chọn file")));
    const fileInput = screen.getByLabelText("Chọn file bài làm");
    const file = new File(["nội dung"], "bai-tap-buoi-5.pdf", { type: "application/pdf" });
    await act(async () => {
      await userEvent.upload(fileInput, file);
    });
    await waitFor(() => assert.ok(screen.getByText("bai-tap-buoi-5.pdf")));
    // KHẲNG ĐỊNH PHỦ ĐỊNH — câu "chưa chọn" phải biến mất, không đứng cạnh tên file thật.
    assert.equal(screen.queryAllByText("Chưa chọn file").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("input file VẪN reachable bằng bàn phím — Tab từ ô link tới đúng input ẩn trong nhãn", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const linkInput = screen.getByLabelText("Link bài làm");
    const fileInput = screen.getByLabelText("Chọn file bài làm");
    linkInput.focus();
    assert.equal(document.activeElement, linkInput);
    // ⚠️ GIỚI HẠN ĐÃ ĐO (không phải suy đoán): jsdom KHÔNG nạp file CSS nào (không Tailwind build),
    // nên đổi `sr-only` (class, dựa vào stylesheet) thành một class CSS ẩn khác (vd `hidden` của
    // Tailwind, cũng set `display:none` qua stylesheet) KHÔNG làm dòng dưới đỏ — jsdom không biết
    // class đó nghĩa là gì. Test này CHỈ khoá được cấu trúc DOM thật (thứ tự input, không
    // `disabled`, không `tabIndex={-1}`) — ĐÃ THỬ đúng cách sai đó, dòng dưới không đỏ, đúng như dự
    // đoán. Khác hẳn: thêm THUỘC TÍNH HTML `hidden` (không phải class) — jsdom NHẬN RA (đã đo:
    // `userEvent` từ chối thao tác lên phần tử đó) — nhưng đó là lỗi không ai gõ nhầm khi định viết
    // `sr-only`. Ghi lại ở đây để người sau không tưởng dòng dưới bắt được MỌI cách ẩn sai.
    await act(async () => {
      await userEvent.tab();
    });
    assert.equal(document.activeElement, fileInput, "Tab từ ô link phải tới ĐÚNG input file (qua nhãn)");
  } finally {
    restore();
    cleanup();
  }
});

// ── Đề bài + chữ đã nộp hiển thị có định dạng — CẢ HAI chỗ, không chỉ một (DR D24/D25, H2) ──

/**
 * Đếm `<li>` do `FormattedText` (danh sách Markdown) dựng — LOẠI TRỪ `<li>` bọc từng dòng lịch sử
 * nộp bài (`rounded-[var(--radius)] border p-3`, chính component này tự vẽ, KHÔNG phải Markdown).
 * Không lọc thì mỗi dòng lịch sử tự cộng 1 vào đếm, làm test đỏ giả khi lịch sử có/không dòng nào —
 * đã đo thật (lần chạy đầu 3 !== 2, đúng 1 dòng lịch sử + 2 mục Markdown).
 */
function soLiMarkdown(): number {
  return Array.from(document.querySelectorAll("li")).filter((li) => !li.className.includes("border")).length;
}

test("đề bài `prompt_markdown` có Markdown ⇒ render qua FormattedText (đậm/danh sách), KHÔNG còn chữ thô", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  try {
    await render(assignment({ prompt_markdown: "Viết **đoạn văn** ngắn:\n- ý một\n- ý hai" }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT — đúng cấu trúc DOM do `react-markdown` dựng (`<strong>`, `<li>`),
    // không chỉ chuỗi chữ thô còn nguyên dấu `**`/`-` (counterexample: quên đổi khỏi
    // `whitespace-pre-wrap`).
    assert.equal(document.querySelectorAll("strong").length, 1);
    assert.equal(soLiMarkdown(), 2);
    assert.match(document.body.textContent ?? "", /đoạn văn/);
    assert.match(document.body.textContent ?? "", /ý một/);
  } finally {
    restore();
    cleanup();
  }
});

test("chữ đã nộp `submission_text` trong lịch sử CŨNG có Markdown ⇒ render qua ĐÚNG component (không chỉ đề bài)", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [
            submissionItem({
              id: 1,
              attempt_no: 1,
              status: "needs_revision",
              submission_text: "Bài làm **quan trọng**:\n- việc một\n- việc hai",
            }),
          ],
        },
      }),
    },
  ]);
  try {
    // Đề bài KHÔNG có Markdown ở test này — cô lập đúng CHỖ đang canh (lịch sử nộp), tránh test đỏ
    // vì lý do khác (đề bài) khi mutant chỉ hỏng đúng một trong hai chỗ.
    await render(assignment({ prompt_markdown: "Đề trơn, không markdown" }));
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    assert.equal(document.querySelectorAll("strong").length, 1);
    assert.equal(soLiMarkdown(), 2);
    assert.match(document.body.textContent ?? "", /quan trọng/);
    assert.match(document.body.textContent ?? "", /việc một/);
    // KHẲNG ĐỊNH PHỦ ĐỊNH — dấu `**`/`- ` thô KHÔNG còn hiện nguyên văn (mutant "in text thô" vẫn
    // có thể chứa chữ "quan trọng" nhưng sẽ còn nguyên dấu `**quan trọng**`).
    assert.equal(document.body.textContent?.includes("**quan trọng**"), false);
  } finally {
    restore();
    cleanup();
  }
});

test("lần nộp KHÔNG có `submission_text` (`null`, chỉ file/link) ⇒ không dựng khối FormattedText rỗng", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [submissionItem({ id: 1, attempt_no: 1, submission_text: null, external_url: "https://x.test/a" })],
        },
      }),
    },
  ]);
  try {
    await render(assignment());
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    // Đề bài "Viết một đoạn văn ngắn." (fixture mặc định, không markdown) → đúng 0 `<strong>`/`<li>`
    // nếu lịch sử không tự vẽ khối rỗng cho `submission_text: null`.
    assert.equal(document.querySelectorAll("strong").length, 0);
    assert.equal(soLiMarkdown(), 0);
  } finally {
    restore();
    cleanup();
  }
});

// Review remediation HINT (Minor) — D25 "feedback_text giữ chữ thô" (KHÔNG qua FormattedText) có
// docstring nói vậy nhưng chưa có test nào canh; bọc `feedback_text` bằng `FormattedText` vẫn xanh
// ở mọi test cũ (không test nào gõ cú pháp Markdown vào `feedback_text`).
test("`feedback_text` của giảng viên giữ CHỮ THÔ — cú pháp Markdown (`**...**`) KHÔNG được diễn giải, dấu `*` còn nguyên văn", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [
            submissionItem({
              id: 1,
              attempt_no: 1,
              status: "passed",
              submission_text: null,
              review: {
                status: "passed",
                score: "9",
                feedback_text: "**Tốt** lắm, *tiếp tục* phát huy!",
                reviewed_at: "2026-09-16T10:00:00.000Z",
                reviewer: { ho_ten: "Cô Lan" },
              },
            }),
          ],
        },
      }),
    },
  ]);
  try {
    // Đề bài mặc định "Viết một đoạn văn ngắn." KHÔNG có Markdown, `submission_text: null` — cô lập
    // đúng chỗ đang canh (feedback), tránh đếm nhầm `<strong>` từ chỗ khác.
    await render(assignment());
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT — nếu `feedback_text` bị bọc `FormattedText`, `**Tốt**`/`*tiếp tục*`
    // sẽ ra `<strong>`/`<em>` thật (0 phần tử ở đây); giữ chữ thô thì dấu `*` còn NGUYÊN VĂN trong
    // `textContent`, không có `<strong>`/`<em>` nào được sinh ra bởi khối nhận xét.
    assert.equal(document.querySelectorAll("strong").length, 0);
    assert.equal(document.querySelectorAll("em").length, 0);
    assert.match(document.body.textContent ?? "", /\*\*Tốt\*\* lắm, \*tiếp tục\* phát huy!/);
  } finally {
    restore();
    cleanup();
  }
});

// Review remediation HINT (Important, tương tác H1×H3) — `GET .../draft` (H1) gate bằng
// `ACTIVE_ONLY_ENROLLMENT_STATUSES` (chỉ `active`), CHẶT HƠN gate của R-06/R-40 (chấp nhận cả
// `completed`, D11). Một học viên `completed` mở lại một buổi ĐÃ RELEASE trước đây (hợp lệ theo D11)
// bị draft GET từ chối (403/404) dù R-06 đọc lịch sử bình thường — bản trước để lỗi đó làm SẬP CẢ
// SECTION (`Promise.all`), mất cả đề bài lẫn lịch sử, "Thử lại" không bao giờ thành công (enrollment
// vẫn `completed`, gọi lại vẫn 403). Vi phạm D25 "đề bài … mọi chỗ đang in prompt_markdown" và "chữ
// đã nộp trong lịch sử nộp".
test("D25/H1×H3 — GET .../draft trả 403 (học viên `completed` mở lại buổi cũ) ⇒ đề bài + lịch sử VẪN hiện, KHÔNG sập cả section, form thay bằng khối 'không nộp thêm'", async () => {
  const clock = fakeDraftClock();
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [
            submissionItem({
              id: 1,
              attempt_no: 1,
              status: "needs_revision",
              submission_text: "bài cũ **quan trọng**",
            }),
          ],
        },
      }),
    },
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/draft"),
      respond: () => ({
        status: 403,
        body: { success: false, error: { code: "NOT_ENROLLED", message: "…", details: null, correlation_id: "c1" } },
      }),
    },
    // Chỉ để KHÔNG NÉM LỖI "không khớp route" nếu bộ phòng thủ hỏng và một PUT lỡ được gửi — mã lỗi
    // ở đây không quan trọng, PUT này KHÔNG ĐƯỢC PHÉP xảy ra (xem khẳng định cuối test).
    {
      match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
      respond: () => ({
        status: 403,
        body: { success: false, error: { code: "NOT_ENROLLED", message: "…", details: null, correlation_id: "c1" } },
      }),
    },
  ]);
  try {
    await render(assignment({ prompt_markdown: "Đề bài **quan trọng** — vẫn phải hiện" }));
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT NHẤT — trước bản sửa, `waitFor` dưới đây KHÔNG BAO GIỜ thoả: cả
    // section rơi vào `ErrorState` ("Không tải được dữ liệu … Thử lại"), "Lần 1" không bao giờ hiện.
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    // Đề bài VẪN render qua FormattedText (đậm) — không mất, không rơi về chữ thô/màn lỗi.
    assert.equal(document.querySelectorAll("strong").length, 2, "1 <strong> đề bài + 1 <strong> lịch sử");
    assert.match(document.body.textContent ?? "", /Đề bài quan trọng/);
    assert.match(document.body.textContent ?? "", /bài cũ quan trọng/);
    // KHẲNG ĐỊNH PHỦ ĐỊNH — không rơi vào màn lỗi chung của toàn section.
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
    // Ghi danh không còn đang học ⇒ server từ chối cả lưu nháp lẫn nộp bài: form được thay bằng khối trạng thái
    // (cùng kiểu khối "đã đạt"), không còn ô soạn, nút "Lưu nháp" hay "Nộp bài" để bấm vào một lỗi.
    const khoi = screen.getByTestId("assignment-not-active");
    assert.equal(khoi.textContent, ASSIGNMENT_ENROLLMENT_NOT_ACTIVE);
    assert.equal(screen.queryAllByRole("button", { name: "Lưu nháp" }).length, 0);
    assert.equal(screen.queryAllByRole("button", { name: /Nộp/ }).length, 0);
    assert.equal(document.querySelectorAll("form").length, 0);
    act(() => {
      clock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length,
      0,
      "không được có PUT nháp nào khi draftUnavailable",
    );
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

// Cùng ca trên nhưng draft GET trả 404 (thay vì 403) — D25/D27 gọi hai mã này là "không có quyền/
// không thấy" của CÙNG một gate; cả hai phải được xử lý giống nhau (không phải chỉ 403).
test("D25/H1×H3 — GET .../draft trả 404 ⇒ CÙNG hành vi như 403: đề bài + lịch sử vẫn hiện", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/draft"),
      respond: () => ({
        status: 404,
        body: { success: false, error: { code: "NOT_FOUND", message: "…", details: null, correlation_id: "c1" } },
      }),
    },
  ]);
  try {
    await render(assignment({ prompt_markdown: "Đề bài vẫn hiện" }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    assert.match(document.body.textContent ?? "", /Đề bài vẫn hiện/);
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ── "Hết lượt" / "đang có bài chờ chấm" — nút tắt có lời giải thích, HAI câu khác nhau ──────

test("đã dùng hết lượt nộp → nút 'Nộp bài' tắt, kèm câu ĐÚNG LÝ DO, ô soạn khoá", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [
            submissionItem({ id: 1, attempt_no: 1, status: "needs_revision" }),
            submissionItem({ id: 2, attempt_no: 2, status: "needs_revision" }),
          ],
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 2 }));
    await waitFor(() => assert.ok(screen.getByText("Đã dùng hết 2 lượt nộp cho bài này.")));
    const box = await editorBox();
    // Ô soạn khoá — `contenteditable="false"` (TipTap `setEditable(false)`, thay `disabled` của
    // `<textarea>` cũ: contenteditable KHÔNG có thuộc tính `disabled`).
    assert.equal(box.getAttribute("contenteditable"), "false");
    const nut = screen.getByRole("button", { name: /Nộp bài/ }) as HTMLButtonElement;
    // Nút vẫn tắt dù CÓ THỂ có nội dung (hết lượt thắng, không phải "chưa nhập gì").
    assert.equal(nut.disabled, true);
  } finally {
    restore();
    cleanup();
  }
});

test("chưa có nội dung → 'Nộp bài' tắt kèm câu nói cần làm gì, còn focus được; có link thì bật và câu biến mất", async () => {
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  const CAU = "Anh/chị viết bài, dán link hoặc chọn file để nộp.";
  try {
    await render(assignment({ max_attempts: 3 }));
    const nut = await waitFor(() => screen.getByRole("button", { name: "Nộp bài" }));
    tatCoLyDo(nut, CAU);
    await act(async () => {
      await userEvent.click(nut);
    });
    assert.equal(calls.filter((c) => c.method === "POST").length, 0, "nút tắt bấm không gửi gì");
    await userEvent.type(screen.getByLabelText("Link bài làm"), "https://docs.google.com/x");
    dangBat(screen.getByRole("button", { name: "Nộp bài" }));
    assert.equal(screen.queryAllByText(CAU).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("đang có bài chờ chấm (status='submitted') → nút 'Nộp lại' bật khi có nội dung, kèm câu 'không tính thêm lượt'", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [submissionItem({ id: 1, attempt_no: 1, status: "submitted" })],
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Bản mới sẽ thay bản đang chờ chấm, không tính thêm lượt.")));
    await userEvent.type(screen.getByLabelText("Link bài làm"), "https://docs.google.com/x");
    const nut = screen.getByRole("button", { name: "Nộp lại" }) as HTMLButtonElement;
    assert.equal(nut.disabled, false);
    assert.equal(screen.queryAllByText(/Đã dùng hết/).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("chờ chấm ở lượt CUỐI (1/1) → vẫn 'Nộp lại' được, không hiện câu hết lượt; bản superseded không tính lượt", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [
            submissionItem({ id: 1, attempt_no: 1, status: "superseded" }),
            submissionItem({ id: 2, attempt_no: 1, status: "submitted" }),
          ],
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 1 }));
    await waitFor(() => assert.ok(screen.getByText("Đã thay bằng bản sau")));
    assert.ok(screen.getByText(/Còn\s*0\s*\/\s*1\s*lượt nộp/));
    assert.equal(screen.queryAllByText(/Đã dùng hết/).length, 0);
    await userEvent.type(screen.getByLabelText("Link bài làm"), "https://docs.google.com/x");
    assert.equal((screen.getByRole("button", { name: "Nộp lại" }) as HTMLButtonElement).disabled, false);
  } finally {
    restore();
    cleanup();
  }
});

test("`needs_revision` KHÔNG chặn nộp lại — chỉ 'submitted' mới tính chờ chấm", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: {
          success: true,
          next_cursor: null,
          data: [submissionItem({ id: 1, attempt_no: 1, status: "needs_revision" })],
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    const box = await editorBox();
    assert.notEqual(box.getAttribute("contenteditable"), "false");
    await act(async () => {
      await userEvent.type(box, "sửa lại rồi");
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ }) as HTMLButtonElement;
    assert.equal(nut.disabled, false);
  } finally {
    restore();
    cleanup();
  }
});

test("đã có lượt `passed` → không dựng form nộp, câu 'đã đạt' thay chỗ form", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({
        status: 200,
        body: { success: true, next_cursor: null, data: [submissionItem({ id: 1, attempt_no: 1, status: "passed" })] },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Bài này đã đạt — không nộp thêm.")));
    assert.ok(screen.queryByRole("button", { name: /Nộp bài|Nộp lại/ }) === null);
    assert.ok(screen.queryByLabelText("Link bài làm") === null);
    assert.ok(screen.queryByLabelText("Chọn file bài làm") === null);
  } finally {
    restore();
    cleanup();
  }
});

// ── "Upload hỏng thì không nộp bài" ─────────────────────────────────────────────────────────

test("PUT lên kho lưu trữ trả lỗi (500) → KHÔNG gọi POST /v1/assignments/:id/submissions, hiện đúng câu", async () => {
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
    {
      match: (url, method) => method === "POST" && url === "/v1/me/assignments/501/upload-intents",
      respond: () => ({
        status: 201,
        body: {
          success: true,
          data: {
            upload_id: "up1",
            upload_url: "https://r2.example.test/put/up1",
            expires_at: "2026-09-15T10:15:00.000Z",
          },
        },
      }),
    },
    {
      // PUT thẳng lên "R2" — KHÔNG phải `/v1/*`, mô phỏng kho lưu trữ trả lỗi.
      match: (url, method) => method === "PUT" && url === "https://r2.example.test/put/up1",
      respond: () => ({ status: 500, body: {} }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const fileInput = screen.getByLabelText("Chọn file bài làm");
    const file = new File(["nội dung"], "bai.pdf", { type: "application/pdf" });
    await act(async () => {
      await userEvent.upload(fileInput, file);
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    await act(async () => {
      await userEvent.click(nut);
    });
    await waitFor(() =>
      assert.ok(screen.getByText("Tải file lên không thành công — chưa nộp bài, thử chọn lại file.")),
    );
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT NHẤT của test này — xem docstring đầu file.
    const goiSubmit = calls.filter((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions");
    assert.equal(goiSubmit.length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("PUT lên kho lưu trữ MẤT MẠNG (fetch ném lỗi, không phải status non-ok) → CÙNG câu upload-failure, KHÔNG rơi vào câu chung", async () => {
  const original = globalThis.fetch;
  const goi: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    goi.push(`${method}:${url}`);
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "POST" && url === "/v1/me/assignments/501/upload-intents") {
      return json(
        {
          success: true,
          data: {
            upload_id: "up1",
            upload_url: "https://r2.example.test/put/up1",
            expires_at: "2026-09-15T10:15:00.000Z",
          },
        },
        201,
      );
    }
    if (method === "PUT" && url === "https://r2.example.test/put/up1") {
      throw new TypeError("Failed to fetch");
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const fileInput = screen.getByLabelText("Chọn file bài làm");
    const file = new File(["nội dung"], "bai.pdf", { type: "application/pdf" });
    await act(async () => {
      await userEvent.upload(fileInput, file);
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    await act(async () => {
      await userEvent.click(nut);
    });
    await waitFor(() =>
      assert.ok(screen.getByText("Tải file lên không thành công — chưa nộp bài, thử chọn lại file.")),
    );
    // KHẲNG ĐỊNH PHỦ ĐỊNH — review remediation B-T3: bản đầu để lỗi mạng trồi ra dạng `Error` trần,
    // rơi vào câu CHUNG này. Sửa xong thì câu chung KHÔNG được xuất hiện ở đây.
    assert.equal(screen.queryAllByText("Lỗi từ hệ thống, chưa nộp được — thử lại.").length, 0);
    assert.equal(goi.some((c) => c.startsWith("POST:/v1/assignments/501/submissions")), false);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("ô chọn file có accept gồm ảnh JPG, WebP, HEIC/HEIF; ảnh HEIC File.type rỗng đi tới bước xin vé với image/heic", async () => {
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
    {
      match: (url, method) => method === "POST" && url === "/v1/me/assignments/501/upload-intents",
      respond: () => ({ status: 500, body: { success: false, error: { code: "INTERNAL_ERROR", message: "x" } } }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const fileInput = screen.getByLabelText("Chọn file bài làm") as HTMLInputElement;
    const accept = fileInput.accept.split(",");
    for (const mime of ["image/jpeg", "image/webp", "image/heic", "image/heif", ".heic", ".heif"]) assert.ok(accept.includes(mime), mime);
    await act(async () => {
      await userEvent.upload(fileInput, new File(["heic"], "IMG_0001.HEIC", { type: "" }));
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    await waitFor(() => assert.ok(calls.some((c) => c.method === "POST" && c.url === "/v1/me/assignments/501/upload-intents")));
    const intent = calls.find((c) => c.url === "/v1/me/assignments/501/upload-intents")!;
    assert.equal(intent.jsonBody?.mime_type, "image/heic");
  } finally {
    restore();
    cleanup();
  }
});

test("chọn file MIME không được hỗ trợ → chặn NGAY Ở CLIENT (không một request POST nào), hiện đúng câu", async () => {
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const fileInput = screen.getByLabelText("Chọn file bài làm");
    const file = new File(["MZ"], "virus.exe", { type: "application/x-msdownload" });
    // Hộp chọn file thật cho đổi sang "Mọi tệp" dù `accept` có lọc, nên test tắt bộ lọc `accept` của user-event.
    await act(async () => {
      await userEvent.setup({ applyAccept: false }).upload(fileInput, file);
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    await act(async () => {
      await userEvent.click(nut);
    });
    await waitFor(() => assert.ok(screen.getByText("Định dạng file này chưa được hỗ trợ.")));
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT — chặn Ở CLIENT nghĩa là KHÔNG một request POST nào (kể cả xin
    // upload-intent) chạy, ngoài GET lịch sử lúc mở trang.
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("nộp có file thành công → input file bị XOÁ (remount qua key), không còn tên file cũ, chọn lại được ngay", async () => {
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
    {
      match: (url, method) => method === "POST" && url === "/v1/me/assignments/501/upload-intents",
      respond: () => ({
        status: 201,
        body: {
          success: true,
          data: {
            upload_id: "up1",
            upload_url: "https://r2.example.test/put/up1",
            expires_at: "2026-09-15T10:15:00.000Z",
          },
        },
      }),
    },
    {
      match: (url, method) => method === "PUT" && url === "https://r2.example.test/put/up1",
      respond: () => ({ status: 200, body: {} }),
    },
    {
      match: (url, method) => method === "POST" && url === "/v1/assignments/501/submissions",
      respond: () => ({
        status: 200,
        body: {
          success: true,
          data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const fileInputTruoc = screen.getByLabelText("Chọn file bài làm") as HTMLInputElement;
    const file = new File(["nội dung"], "bai.pdf", { type: "application/pdf" });
    await act(async () => {
      await userEvent.upload(fileInputTruoc, file);
    });
    assert.equal(fileInputTruoc.files?.length, 1);
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    await act(async () => {
      await userEvent.click(nut);
    });
    await waitFor(() =>
      assert.equal(
        calls.filter((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions").length,
        1,
      ),
    );
    // D20 — Web LUÔN gửi `cohort_id` ở CẢ HAI lời gọi ghi (xin upload-intent + nộp bài), đúng
    // `cohortId` component nhận từ prop (URL `/lop-cua-toi/:cohortId/...`).
    const goiUploadIntent = calls.find(
      (c) => c.method === "POST" && c.url === "/v1/me/assignments/501/upload-intents",
    );
    assert.equal(goiUploadIntent?.jsonBody?.cohort_id, COHORT_ID);
    const goiSubmitVoiFile = calls.find(
      (c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions",
    );
    assert.equal(goiSubmitVoiFile?.jsonBody?.cohort_id, COHORT_ID);
    const fileInputSau = screen.getByLabelText("Chọn file bài làm") as HTMLInputElement;
    // Review remediation B-T3 — khẳng định CÓ SỨC PHÂN BIỆT nhất: phần tử DOM phải là MỘT NODE MỚI
    // (remount qua `key`), không chỉ "files rỗng" — set `.value` tay cũng rỗng được nhưng không
    // remount, và bản mutant "chỉ `setFile(null)`, quên đổi key" vẫn làm state React sạch trong khi
    // DOM input thật (nếu bị giữ nguyên) có thể còn kẹt tên file cũ ở một số trình duyệt.
    assert.notEqual(fileInputSau, fileInputTruoc);
    assert.equal(fileInputSau.files?.length ?? 0, 0);
    // Review remediation B-int-rem — tên file hiện RA (thay input nguyên sinh) cũng phải quay về
    // "Chưa chọn file" cùng lúc, không kẹt lại tên file cũ dưới khung mới.
    assert.ok(screen.getByText("Chưa chọn file"));
  } finally {
    restore();
    cleanup();
  }
});

// ── "gửi thành công ⇒ lịch sử tải lại" ──────────────────────────────────────────────────────

test("nộp bằng chữ (không file) thành công → gọi ĐÚNG endpoint, lịch sử TẢI LẠI từ server", async () => {
  let luotDocLichSu = 0;
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => {
        luotDocLichSu += 1;
        // Lượt ĐẦU rỗng; lượt SAU (sau khi nộp) có 1 dòng — nếu component tự vẽ thêm ở client mà
        // không gọi lại GET này, `luotDocLichSu` sẽ dừng ở 1 và dòng mới sẽ không bao giờ xuất hiện.
        return {
          status: 200,
          body: {
            success: true,
            next_cursor: null,
            data:
              luotDocLichSu === 1
                ? []
                : [submissionItem({ id: 9, attempt_no: 1, status: "submitted", submission_text: "bài làm" })],
          },
        };
      },
    },
    {
      match: (url, method) => method === "POST" && url === "/v1/assignments/501/submissions",
      respond: () => ({
        status: 200,
        body: {
          success: true,
          data: {
            submissionId: "9",
            attemptNo: 1,
            status: "submitted",
            isLate: false,
            submittedAt: "2026-09-15T10:00:00.000Z",
          },
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    await act(async () => {
      await userEvent.click(nut);
    });
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    assert.equal(luotDocLichSu, 2);
    const goiSubmit = calls.filter((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions");
    assert.equal(goiSubmit.length, 1);
    // Không đụng route upload-intents — không có file thì không xin upload.
    assert.equal(calls.some((c) => c.url.includes("upload-intents")), false);
    // D20 — nộp bằng chữ (không file) VẪN gửi `cohort_id`.
    assert.equal(goiSubmit[0]?.jsonBody?.cohort_id, COHORT_ID);
  } finally {
    restore();
    cleanup();
  }
});

test("bấm 'Nộp bài' lần hai trong lúc lần đầu ĐANG GỬI → chỉ MỘT lần gọi submit", async () => {
  let submitGoi = 0;
  // Cùng khuôn `deferredFetch` (`test/kit.tsx`) — định nghĩa-chắc-chắn (`!`), gán trong closure của
  // `new Promise`, đọc ở `finally` để giải phóng promise treo, tránh cảnh báo "unhandled rejection".
  let hoanTatSubmit!: () => void;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      submitGoi += 1;
      return new Promise<Response>((resolve) => {
        hoanTatSubmit = () =>
          resolve(
            json({
              success: true,
              data: { submissionId: "1", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
            }),
          );
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ }) as HTMLButtonElement;
    await act(async () => {
      await userEvent.click(nut);
    });
    // Nút đã khoá NGAY sau lần bấm đầu — bấm lần hai không tạo thêm request.
    assert.equal(nut.disabled, true);
    await act(async () => {
      await userEvent.click(nut);
    });
    assert.equal(submitGoi, 1);
  } finally {
    hoanTatSubmit();
    globalThis.fetch = original;
    cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// ── H3 — ô soạn thảo kiểu Word + tự lưu nháp (DR §9 D26/D27) ─────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════════════════

function draftHandler(over: { submission_text?: string | null; external_url?: string | null } | null) {
  return {
    match: (url: string, method: string) => method === "GET" && url.startsWith("/v1/me/assignments/501/draft"),
    respond: () => ({
      status: 200,
      body: {
        success: true,
        data:
          over === null
            ? null
            : {
                submission_text: over.submission_text ?? null,
                external_url: over.external_url ?? null,
                updated_at: "2026-09-12T09:00:00.000Z",
              },
      },
    }),
  };
}

const submissionsEmpty = {
  match: (url: string, method: string) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
  respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
};

test("mở trang có nháp sẵn ⇒ GET nháp gọi đúng cohort_id, nạp vào CẢ ô soạn LẪN ô link", async () => {
  const { calls, restore } = stubRoutes([
    submissionsEmpty,
    draftHandler({ submission_text: "nháp đang gõ dở", external_url: "https://x.test/link" }),
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await waitFor(() => assert.match(box.textContent ?? "", /nháp đang gõ dở/));
    const link = screen.getByLabelText("Link bài làm") as HTMLInputElement;
    assert.equal(link.value, "https://x.test/link");
    const goiDraft = calls.find((c) => c.method === "GET" && c.url.startsWith("/v1/me/assignments/501/draft"));
    assert.ok(goiDraft, "phải gọi GET .../draft lúc mở trang");
    assert.ok(goiDraft?.url.includes(`cohort_id=${COHORT_ID}`), "phải gửi cohort_id (D20)");
    // Có nội dung nạp sẵn ⇒ nút Nộp bài PHẢI bấm được ngay, không cần gõ lại từ đầu.
    const nut = screen.getByRole("button", { name: /Nộp bài/ }) as HTMLButtonElement;
    assert.equal(nut.disabled, false);
  } finally {
    restore();
    cleanup();
  }
});

test("KHÔNG có nháp ⇒ ô soạn và ô link đều trống, không gọi PUT nào lúc mở trang", async () => {
  const { calls, restore } = stubRoutes([submissionsEmpty, draftHandler(null)]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    assert.equal(box.textContent, "");
    assert.equal((screen.getByLabelText("Link bài làm") as HTMLInputElement).value, "");
    assert.equal(calls.some((c) => c.method === "PUT"), false);
  } finally {
    restore();
    cleanup();
  }
});

test("gõ 10 ký tự liên tiếp ⇒ ĐÚNG MỘT hẹn giờ tự lưu đang treo, KHÔNG phải một hẹn giờ mỗi phím", async () => {
  const clock = fakeDraftClock();
  const { restore } = stubRoutes([submissionsEmpty, draftHandler(null)]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "0123456789");
    });
    // Mutation "lưu mỗi phím" sẽ để lại 10 hẹn giờ (mỗi phím một cái, không huỷ cái cũ) — đúng cài
    // đặt (D27 "huỷ hẹn giờ CŨ rồi đặt lại") chỉ còn ĐÚNG MỘT, ứng với lần gõ CUỐI.
    assert.equal(clock.pendingCount(), 1, `phải còn đúng 1 hẹn giờ treo, đang có ${clock.pendingCount()}`);
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

// Remediation finding 3 — "Tự lưu 2 giây" trước đây chỉ khoá "bắn được sau khi hẹn giờ đi qua",
// không khoá ĐÚNG MỐC 2000ms. Test dưới đây khoá cả hai phía của mốc: còn 1ms trước hạn (1999ms)
// tuyệt đối chưa được PUT nào; đúng lúc chạm mốc (2000ms) phải PUT ngay, không đợi thêm.
test("tự lưu bắn ĐÚNG 2000ms sau lần gõ cuối — 1999ms còn CHƯA có PUT nào, 2000ms có ĐÚNG một", async () => {
  const clock = fakeDraftClock();
  const { calls, restore } = stubRoutes([
    submissionsEmpty,
    draftHandler(null),
    {
      match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
      respond: () => ({
        status: 200,
        body: {
          success: true,
          data: { submission_text: "0123456789", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" },
        },
      }),
    },
  ]);
  const demPut = () => calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length;
  try {
    // Khoá luôn CHÍNH hằng số — một mutant đổi `DRAFT_AUTOSAVE_DELAY_MS` (vd sang 1000/3000) phải bị
    // bắt Ở ĐÂY trước tiên, KHÔNG dựa vào hằng số đó để tính mốc `advance` bên dưới (đo được: dùng
    // `DRAFT_AUTOSAVE_DELAY_MS - 1`/`+1` cho `advance` khiến test tự chạy theo BẤT KỲ giá trị hằng số
    // nào, kể cả sai — test đó vẫn xanh dù đổi hằng số thành 1000ms). Hai mốc `advance` dưới đây dùng
    // SỐ VIẾT THẲNG 1999/2000 (đúng nguyên văn D27 "2 giây"), độc lập với biến số nguồn.
    assert.equal(DRAFT_AUTOSAVE_DELAY_MS, 2000, "D27 'tự lưu 2 giây' — hằng số phải đúng 2000ms");
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "0123456789");
    });
    act(() => {
      clock.advance(1999);
    });
    // Nhường event loop một nhịp — nếu mutant bắn SỚM (vd hẹn giờ đặt < 2000ms), PUT sẽ đã đi ở đây.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(demPut(), 0, `1999ms — chưa đủ 2 giây, KHÔNG được gọi PUT nào (đang có ${demPut()})`);
    act(() => {
      clock.advance(1); // tổng cộng đúng mốc 2000ms
    });
    await waitFor(() => assert.equal(demPut(), 1, `2000ms — phải có ĐÚNG một PUT (đang có ${demPut()})`));
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

test("hẹn giờ tự lưu bắn ⇒ ĐÚNG MỘT PUT nháp, mang đủ nội dung mới nhất", async () => {
  const clock = fakeDraftClock();
  const { calls, restore } = stubRoutes([submissionsEmpty, draftHandler(null), {
    match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
    respond: () => ({
      status: 200,
      body: { success: true, data: { submission_text: "0123456789", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" } },
    }),
  }]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "0123456789");
    });
    act(() => {
      clock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await waitFor(() => assert.ok(screen.getByText(/Đã lưu nháp lúc/)));
    const goiPut = calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft");
    assert.equal(goiPut.length, 1);
    assert.equal(goiPut[0]?.jsonBody?.submission_text, "0123456789");
    assert.equal(goiPut[0]?.jsonBody?.cohort_id, COHORT_ID);
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

test("bấm 'Lưu nháp' ⇒ PUT NGAY, không cần chờ hẹn giờ", async () => {
  const clock = fakeDraftClock();
  const { calls, restore } = stubRoutes([submissionsEmpty, draftHandler(null), {
    match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
    respond: () => ({
      status: 200,
      body: { success: true, data: { submission_text: "lưu ngay", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" } },
    }),
  }]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "lưu ngay");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() =>
      assert.equal(calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length, 1),
    );
    assert.ok(screen.getByText(/Đã lưu nháp lúc/));
    // Hẹn giờ debounce (nếu còn đang treo từ lúc gõ) phải bị huỷ khi lưu ngay — không bắn thêm PUT
    // thứ hai sau đó (kiểm bằng cách cho đồng hồ trôi qua đúng mốc 2s và đếm lại số PUT — vẫn phải
    // là 1; hẹn giờ đó đã bị `saveDraftNow` huỷ, `advance` không còn gì để bắn).
    act(() => {
      clock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length, 1);
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

test("PUT nháp lỗi ⇒ hiện 'Chưa lưu được — thử lại.', nút Nộp bài VẪN bấm được", async () => {
  const { restore } = stubRoutes([submissionsEmpty, draftHandler(null), {
    match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
    respond: () => ({ status: 500, body: { success: false, error: { code: "INTERNAL", message: "…", details: null, correlation_id: "c1" } } }),
  }]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài đang gõ");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Chưa lưu được — thử lại.")));
    const nut = screen.getByRole("button", { name: /Nộp bài/ }) as HTMLButtonElement;
    assert.equal(nut.disabled, false, "D27: lưu lỗi KHÔNG được chặn nút Nộp bài");
  } finally {
    restore();
    cleanup();
  }
});

// Remediation finding 1 — review độc lập: `saveDraftNow` không theo dõi một `PUT` ĐANG BAY, nên
// bấm "Nộp bài" trong lúc một `PUT` nháp (nút "Lưu nháp"/hẹn giờ vừa bắn) vẫn đang chờ mạng có thể
// để `PUT` đó hoàn tất SAU khi `POST .../submissions` đã chạy xong — server chỉ xoá nháp TRONG
// transaction ghi bài (`writeSubmission`, H1), không biết gì về một `PUT` khác đến SAU; `PUT` đó ghi
// đè lại y hệt nháp vừa bị xoá, tạo "nháp ma" không bao giờ tự mất. Test dùng `fetch` GIẢ với PUT bị
// TRÌ HOÃN (không dùng `stubRoutes` — cần giữ lại quyền điều khiển CHÍNH XÁC lúc PUT "về").
test("PUT nháp ĐANG BAY lúc bấm Nộp bài ⇒ đợi PUT xong RỒI MỚI gửi POST — không tạo nháp 'ma' sau khi server đã xoá", async () => {
  let luotDocLichSu = 0;
  const calls: { method: string; url: string }[] = [];
  // Cùng khuôn `hoanTatSubmit` (test "bấm 'Nộp bài' lần hai…" ở trên) — định nghĩa-chắc-chắn (`!`),
  // gán trong closure của `new Promise`.
  let hoanTatPut!: () => void;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      luotDocLichSu += 1;
      return json({
        success: true,
        next_cursor: null,
        data: luotDocLichSu === 1 ? [] : [submissionItem({ id: 9, attempt_no: 1, status: "submitted" })],
      });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      return new Promise<Response>((resolve) => {
        hoanTatPut = () =>
          resolve(
            json({
              success: true,
              data: { submission_text: "bài đang gõ", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" },
            }),
          );
      });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      return json({
        success: true,
        data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài đang gõ");
    });
    // Bấm "Lưu nháp" ⇒ PUT rời trình duyệt NGAY, nhưng response bị giữ lại (mạng chậm).
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "PUT").length, 1));

    // Bấm "Nộp bài" NGAY TRONG LÚC PUT ở trên vẫn đang bay (chưa resolve).
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT NHẤT — trên `4b0e290` (chưa sửa), POST được gửi NGAY LẬP TỨC, không
    // đợi PUT. Sau khi sửa: `guiBai` phải ĐỢI promise của PUT đang bay xong rồi mới gửi POST, nên
    // TẠI THỜI ĐIỂM NÀY (PUT còn treo, chưa gọi `hoanTatPut`) tuyệt đối chưa có request POST nào.
    assert.equal(
      calls.filter((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions").length,
      0,
      "POST nộp bài không được gửi trước khi PUT nháp đang bay hoàn tất",
    );

    // Giờ mới cho PUT "về" — POST phải được gửi NGAY SAU ĐÓ.
    hoanTatPut();
    await waitFor(() =>
      assert.equal(calls.filter((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions").length, 1),
    );
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    // Không có PUT NÀO KHÁC được gửi thêm (không có nháp "ma" tạo lại sau khi server đã xoá nháp
    // trong `writeSubmission`) — tổng số PUT dừng ở ĐÚNG 1, kể cả sau khi lịch sử đã tải lại xong.
    assert.equal(calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length, 1);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("Editor xuất Markdown — bấm Đậm rồi gõ, nộp bài ⇒ submissionText gửi lên chứa `**…**`, danh sách ⇒ `- `, KHÔNG có HTML", async () => {
  const { calls, restore } = stubRoutes([
    submissionsEmpty,
    draftHandler(null),
    {
      match: (url, method) => method === "POST" && url === "/v1/assignments/501/submissions",
      respond: () => ({
        status: 200,
        body: {
          success: true,
          data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    // CẢ CHUỖI thao tác trong MỘT `act()` — tách thành nhiều `act()` riêng (đã thử) làm mất đúng vị
    // trí con trỏ giữa các bước dưới jsdom (không có layout thật để "click lấy focus lại" định vị
    // đúng chỗ); gộp lại khớp đúng khuôn của test "khứ hồi" (dưới) đã đo là ổn định.
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Đậm" }));
      await userEvent.type(box, "chữ đậm");
      // Tắt Đậm, xuống dòng mới, bật danh sách chấm — tránh dòng danh sách bị coi là tiếp nối đoạn
      // đậm. Gộp chữ thật với `{Enter}{Enter}` trong CÙNG một `userEvent.type()` (không tách một
      // lượt gọi CHỈ TOÀN phím đặc biệt) — cùng khuôn đã đo ổn định ở test "khứ hồi" bên dưới; tách
      // riêng một lượt `type(box, "{Enter}")` không kèm chữ thật làm ProseMirror/jsdom định vị con
      // trỏ sai chỗ ở lượt gõ TIẾP THEO (đã đo: "việc một" rơi ra ngoài mục danh sách rỗng).
      await userEvent.click(screen.getByRole("button", { name: "Đậm" }));
      await userEvent.type(box, " tiếp{Enter}{Enter}");
      await userEvent.click(screen.getByRole("button", { name: "Danh sách chấm" }));
      await userEvent.type(box, "việc một{Enter}việc hai");
    });
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    await act(async () => {
      await userEvent.click(nut);
    });
    await waitFor(() =>
      assert.equal(calls.filter((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions").length, 1),
    );
    const body = calls.find((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions")?.jsonBody;
    const text = String(body?.submissionText ?? "");
    assert.ok(text.includes("**chữ đậm** tiếp"), `thiếu **…** trong payload: ${JSON.stringify(text)}`);
    assert.match(text, /^- việc một$/m, `thiếu danh sách chấm trong payload: ${JSON.stringify(text)}`);
    assert.match(text, /^- việc hai$/m, `thiếu mục danh sách thứ hai trong payload: ${JSON.stringify(text)}`);
    // Mutation "gửi HTML" — không được có bất kỳ dấu `<` nào trong chữ gửi lên.
    assert.equal(text.includes("<"), false);
  } finally {
    restore();
    cleanup();
  }
});

// Remediation finding 2 — bản trước hardcode `NOI_DUNG` (một chuỗi Markdown gõ tay, tách rời khỏi
// editor thật) làm nội dung "lịch sử tải lại", nên test không bao giờ có thể phát hiện counterexample
// "Serializer khác tập con của renderer" (DR §9, Acceptance H3 "Khứ hồi editor → hiển thị giữ cấu
// trúc"): dù `SubmissionEditor` xuất ra bất cứ gì, `NOI_DUNG` vẫn luôn là markdown ĐÚNG, và test vẫn
// xanh. Bản này ĐỌC LẠI CHÍNH `submissionText` mà request POST thật đã gửi lên (`jsonBody`, tham số
// thứ ba của `respond`, xem docstring `stubRoutes`), rồi feed NGUYÊN VĂN giá trị đó vào response GET
// lịch sử — mô phỏng đúng vòng lưu trữ thật (server lưu gì, trả lại đúng cái đó).
test("khứ hồi: markdown editor xuất ra → hiển thị lại (H2 FormattedText) đúng cấu trúc đậm + danh sách", async () => {
  let luotDocLichSu = 0;
  // Bọc trong một object (không phải `let` trần) — TypeScript hẹp kiểu của một biến `let` bị đóng
  // trong closure THEO ĐÚNG lúc closure đó ĐƯỢC KHAI BÁO, không cập nhật lại sau (giới hạn narrowing
  // qua closure boundary đã biết); đọc qua thuộc tính object thì luôn đọc lại qua tham chiếu, không
  // dính giới hạn đó.
  const submitted: { text: string | null } = { text: null };
  const { calls, restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => {
        luotDocLichSu += 1;
        return {
          status: 200,
          body: {
            success: true,
            next_cursor: null,
            data:
              luotDocLichSu === 1
                ? []
                : [submissionItem({ id: 9, attempt_no: 1, status: "submitted", submission_text: submitted.text })],
          },
        };
      },
    },
    draftHandler(null),
    {
      match: (url, method) => method === "POST" && url === "/v1/assignments/501/submissions",
      respond: (_url, _method, jsonBody) => {
        // Đọc lại ĐÚNG chữ vừa gửi lên — KHÔNG một hằng số tách rời. `String(...)` vì `submissionText`
        // luôn là chuỗi khi có nội dung (test này luôn gõ chữ trước khi nộp).
        submitted.text = String(jsonBody?.submissionText ?? "");
        return {
          status: 200,
          body: {
            success: true,
            data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
          },
        };
      },
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3, prompt_markdown: "Đề trơn" }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Đậm" }));
      await userEvent.type(box, "quan trọng");
      await userEvent.click(screen.getByRole("button", { name: "Đậm" }));
      await userEvent.type(box, " rồi{Enter}{Enter}");
      await userEvent.click(screen.getByRole("button", { name: "Danh sách chấm" }));
      await userEvent.type(box, "việc một{Enter}việc hai");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    // Lịch sử tải lại từ server — hiển thị qua CÙNG `FormattedText` với đề bài, chữ hiển thị chính
    // là `submittedText` đọc lại từ request POST thật (không phải hằng số gõ tay).
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    assert.ok(submitted.text !== null && submitted.text.length > 0, "POST phải mang submissionText");
    assert.equal(document.querySelectorAll("strong").length, 1);
    assert.equal(soLiMarkdown(), 2);
    assert.match(document.body.textContent ?? "", /quan trọng/);
    assert.match(document.body.textContent ?? "", /việc một/);
    assert.equal(document.body.textContent?.includes("**quan trọng**"), false);
    assert.ok(calls.some((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions"));
  } finally {
    restore();
    cleanup();
  }
});

test("nộp thành công ⇒ ô soạn VÀ ô link trống (server đã xoá nháp, D27)", async () => {
  let luotDocLichSu = 0;
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => {
        luotDocLichSu += 1;
        return {
          status: 200,
          body: {
            success: true,
            next_cursor: null,
            data:
              luotDocLichSu === 1
                ? []
                : [submissionItem({ id: 9, attempt_no: 1, status: "submitted", submission_text: "bài đã nộp" })],
          },
        };
      },
    },
    draftHandler({ submission_text: "nháp cũ", external_url: "https://x.test/link" }),
    {
      match: (url, method) => method === "POST" && url === "/v1/assignments/501/submissions",
      respond: () => ({
        status: 200,
        body: {
          success: true,
          data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
        },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    // Nháp cũ nạp sẵn — chờ nó hiện ra trước khi nộp (đúng luồng thật: mở trang thấy nháp rồi nộp).
    const boxTruoc = await editorBox();
    await waitFor(() => assert.match(boxTruoc.textContent ?? "", /nháp cũ/));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    const boxSau = await editorBox();
    assert.equal(boxSau.textContent, "");
    assert.equal((screen.getByLabelText("Link bài làm") as HTMLInputElement).value, "");
    // Dòng trạng thái tự lưu cũng phải về im lặng (không còn "Đã lưu…"/"Chưa lưu được" của trước).
    assert.equal(screen.queryAllByText(/Đã lưu nháp lúc|Chưa lưu được|Đang lưu/).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ═══════════════════════════════════════════════════════════════════════════════════════════
// ── H5 — một PUT tại một thời điểm, nộp chờ tối đa 3s, xử lý 409, a11y ô soạn (DR §10 D30) ────
// ═══════════════════════════════════════════════════════════════════════════════════════════

test("D30(a) — một PUT tại một thời điểm: PUT #1 đang bay, gõ tiếp + bấm 'Lưu nháp' NHIỀU LẦN ⇒ vẫn chỉ 1 PUT đang chạy; #1 về ⇒ ĐÚNG một PUT tiếp theo mang bản mới nhất", async () => {
  const calls: { method: string; url: string; jsonBody: Record<string, unknown> | null }[] = [];
  let putCount = 0;
  // Cùng khuôn `hoanTatPut` (test H3 "PUT nháp ĐANG BAY…" ở trên) — định nghĩa-chắc-chắn (`!`).
  let hoanTat1!: () => void;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let jsonBody: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") {
      try {
        jsonBody = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        jsonBody = null;
      }
    }
    calls.push({ method, url, jsonBody });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      putCount += 1;
      if (putCount === 1) {
        // PUT #1 TRÌ HOÃN — giữ nguyên "đang bay" trong lúc test gõ tiếp/bấm "Lưu nháp" nhiều lần.
        return new Promise<Response>((resolve) => {
          hoanTat1 = () =>
            resolve(
              json({
                success: true,
                data: { submission_text: "A", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" },
              }),
            );
        });
      }
      return json({
        success: true,
        data: { submission_text: "ABC", external_url: null, updated_at: "2026-09-12T09:06:00.000Z" },
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "A");
    });
    // `fireEvent.click` (KHÔNG `userEvent.click`) cho nút "Lưu nháp" — `userEvent.click` mô phỏng
    // ĐẦY ĐỦ hành vi trình duyệt thật, kể cả CƯỚP FOCUS khỏi ô soạn sang nút vừa bấm; lượt gõ TIẾP
    // THEO khi đó phải tự click lại vào ô soạn (`userEvent.type` làm vậy khi đích chưa có focus), mà
    // jsdom không có layout thật để định vị con trỏ theo toạ độ click — nội dung gõ tiếp rơi vào SAI
    // vị trí (đã đo). `fireEvent.click` chỉ bắn đúng sự kiện `click` (đủ để chạy `onClick` của
    // `saveDraftNow`) mà không giả lập bước đổi focus đó, giữ con trỏ nguyên trong ô soạn — đúng
    // những gì test này cần canh (thứ tự PUT/nội dung), không phải hành vi focus của nút.
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.equal(putCount, 1));

    // Gõ TIẾP trong lúc PUT #1 đang bay, rồi bấm "Lưu nháp" NHIỀU LẦN — D30 (a) "vẫn chỉ 1 PUT".
    await act(async () => {
      await userEvent.type(box, "B");
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await act(async () => {
      await userEvent.type(box, "C");
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT NHẤT — mutation "bỏ single-flight" (mỗi lần lưu gửi ngay một PUT)
    // sẽ làm `putCount` thành 3 ở đây; cài đặt đúng phải vẫn dừng ở 1.
    assert.equal(putCount, 1, `phải vẫn chỉ 1 PUT đang bay, đang có ${putCount}`);

    hoanTat1();
    await waitFor(() =>
      assert.equal(putCount, 2, `PUT #1 về phải bắn ĐÚNG một PUT tiếp theo, đang có ${putCount}`),
    );
    const put2 = calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft")[1];
    assert.equal(
      put2?.jsonBody?.submission_text,
      "ABC",
      `PUT tiếp theo phải mang bản MỚI NHẤT (gộp, không xếp hàng từng phím): ${JSON.stringify(put2?.jsonBody)}`,
    );
    // Không có PUT thứ ba nào bắn thêm sau đó.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(putCount, 2);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("D30(b) — PUT nháp treo MÃI, bấm 'Nộp bài' ⇒ POST đi ĐÚNG lúc 3000ms (2999ms chưa có), PUT bị huỷ (AbortController); đồng hồ DEBOUNCE 2s trôi qua CẢ lúc đang chờ trần 3s LẪN lúc POST đang bay (chậm) ⇒ KHÔNG PUT nào bắn thêm, KHÔNG PUT nào đứng sau POST; nút Nộp không kẹt khoá", async () => {
  // Review remediation H5 (Blocking) — bản trước chỉ giả `submitWaitClock`, không bao giờ cho đồng hồ
  // DEBOUNCE (`draftAutosaveClock`) trôi trong lúc chờ/lúc POST đang bay, nên không bắt được: bấm
  // "Nộp bài" khoá ô soạn (`chanThaoTac=true`) ⇒ `SubmissionEditor` gọi `editor.setEditable(true)` ⇒
  // (bản lỗi) TipTap phát `update` ⇒ `onChangeMarkdown` ⇒ `scheduleAutosave` ĐẶT LẠI một hẹn giờ tự
  // lưu MỚI ngay giữa lúc đang nộp — hẹn giờ đó bắn `saveDraftNow` khi đồng hồ debounce trôi đủ 2s,
  // coalesce vào `pendingLatestRef`, rồi PUT #1 bị huỷ lúc 3s ⇒ `.finally` bắn PUT #2 ĐỘC LẬP với
  // POST ⇒ `calls` thành `PUT | POST | PUT`. Giả CẢ HAI đồng hồ ở đây để canh đúng ca này.
  const waitClock = fakeSubmitWaitClock();
  const draftClock = fakeDraftClock();
  const calls: { method: string; url: string }[] = [];
  let putAborted = false;
  let resolvePost!: () => void;
  let luotDocLichSu = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      luotDocLichSu += 1;
      return json({
        success: true,
        next_cursor: null,
        data: luotDocLichSu === 1 ? [] : [submissionItem({ id: 9, attempt_no: 1, status: "submitted" })],
      });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      // TREO MÃI — chỉ kết thúc khi `AbortController` huỷ (mô phỏng đúng D30 "PUT treo mãi").
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          putAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      // TRÌ HOÃN — mô phỏng "POST chạy chậm" (upload file/mạng chậm, finding scenario 2) để có cửa
      // sổ đủ dài cho đồng hồ debounce trôi qua LẦN THỨ HAI, lúc POST đang bay.
      return new Promise<Response>((resolve) => {
        resolvePost = () =>
          resolve(
            json({
              success: true,
              data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
            }),
          );
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    // Khoá luôn CHÍNH hằng số — cùng lý do `DRAFT_AUTOSAVE_DELAY_MS` ở test debounce phía trên: một
    // mutant đổi `SUBMIT_WAIT_TIMEOUT_MS` phải bị bắt Ở ĐÂY trước tiên, không dựa vào hằng số đó để
    // tính mốc `advance` bên dưới (hai mốc `advance` dùng SỐ VIẾT THẲNG 2999/1, đúng nguyên văn D30).
    assert.equal(SUBMIT_WAIT_TIMEOUT_MS, 3000, "D30 'chờ tối đa 3 giây' — hằng số phải đúng 3000ms");
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "PUT").length, 1));

    const nut = screen.getByRole("button", { name: /Nộp bài/ }) as HTMLButtonElement;
    await act(async () => {
      await userEvent.click(nut);
    });
    assert.equal(nut.disabled, true, "đang chờ/đang gửi — nút phải khoá NGAY (như mọi lượt nộp khác)");

    // Cho đồng hồ DEBOUNCE trôi đủ 2 giây NGAY TRONG LÚC đang chờ trần 3 giây.
    act(() => {
      draftClock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "PUT").length,
      1,
      "hẹn giờ tự lưu KHÔNG được sống lại trong lúc đang nộp bài, dù debounce đã trôi đủ 2s",
    );

    act(() => {
      waitClock.advance(2999);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "POST").length,
      0,
      "2999ms — CHƯA đủ 3 giây, tuyệt đối chưa được gửi POST",
    );
    assert.equal(putAborted, false, "2999ms — chưa tới hạn, PUT chưa bị huỷ");

    act(() => {
      waitClock.advance(1); // tổng cộng đúng mốc 3000ms
    });
    await waitFor(() => assert.equal(putAborted, true, "đúng 3000ms phải huỷ PUT bằng AbortController"));
    await waitFor(() =>
      assert.equal(calls.filter((c) => c.method === "POST").length, 1, "đúng 3000ms phải gửi POST NGAY"),
    );

    // POST ĐANG BAY (chưa resolve) — cho debounce trôi đủ 2 giây LẦN THỨ HAI (finding scenario 2).
    act(() => {
      draftClock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "PUT").length,
      1,
      "vẫn KHÔNG được có PUT nào bắn thêm trong lúc POST đang bay, dù debounce lại trôi đủ 2s",
    );

    resolvePost();
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));

    // KHẲNG ĐỊNH THEO ĐÚNG THỨ TỰ TRONG `calls` — chốt D30 gạch 4 "không PUT nào đứng SAU POST",
    // không chỉ đếm tổng số PUT (một PUT bắn thẳng ngay sau POST vẫn có thể trùng tổng số cũ).
    const iPost = calls.findIndex((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions");
    assert.notEqual(iPost, -1);
    const putSauPost = calls.filter(
      (c, i) => i > iPost && c.method === "PUT" && c.url === "/v1/me/assignments/501/draft",
    );
    assert.equal(putSauPost.length, 0, `không được có PUT nào đứng SAU POST trong calls: ${JSON.stringify(calls)}`);
    assert.equal(calls.filter((c) => c.method === "PUT").length, 1, "tổng cộng vẫn đúng 1 PUT (PUT #1 gốc, đã bị huỷ)");

    // "Không khoá nút nộp" (D30) — nghĩa là lượt nộp không bị TREO VÔ THỜI HẠN vì PUT nháp hỏng: nút
    // phải rời trạng thái "Đang nộp…" (`dangGui` về `false`; nhãn "Nộp lại" vì bài vừa nộp đang chờ
    // chấm), KHÔNG kẹt mãi ở
    // "Đang nộp…" chờ một PUT không bao giờ tự xong. Nút TẮT sau đó (`nutTat`) là bình thường — ô
    // soạn đã trống sau khi nộp xong (D27), không phải dấu hiệu bị kẹt.
    await waitFor(() => assert.ok(screen.getByRole("button", { name: /^Nộp (bài|lại)$/ }), "phải rời 'Đang nộp…', không kẹt lại"));
  } finally {
    globalThis.fetch = original;
    waitClock.restore();
    draftClock.restore();
    cleanup();
  }
});

test("D30 (review-H5 Minor) — PUT nháp bị HUỶ lúc hết hạn 3s, rồi POST SAU ĐÓ thất bại ⇒ dòng trạng thái lưu nháp chuyển 'Chưa lưu được — thử lại.', KHÔNG kẹt mãi ở 'Đang lưu…'", async () => {
  // Review remediation H5 (Minor) — bản trước `return` TRẦN trong nhánh `isAbortError`, để nguyên
  // `savingState` ở "saving"; nếu `submitAssignmentFlow` sau đó LẠI THẤT BẠI (mạng đang chậm — cùng
  // lý do PUT vừa phải huỷ), dòng trạng thái kẹt "Đang lưu…" dù không còn request nào đang chạy, và
  // nháp thật sự CHƯA lưu mà người dùng không được báo.
  const clock = fakeSubmitWaitClock();
  const calls: { method: string; url: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      return json({ success: true, next_cursor: null, data: [] });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      // TREO MÃI — chỉ kết thúc khi `AbortController` huỷ.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      // POST THẤT BẠI NGAY SAU KHI PUT vừa bị huỷ — đúng ca finding nêu ("mạng đang chậm").
      return json(
        { success: false, error: { code: "INTERNAL", message: "…", details: null, correlation_id: "c1" } },
        500,
      );
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "PUT").length, 1));

    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    act(() => {
      clock.advance(SUBMIT_WAIT_TIMEOUT_MS);
    });
    await waitFor(() => assert.ok(screen.getByText("Chưa lưu được — thử lại.")));
    // KHẲNG ĐỊNH PHỦ ĐỊNH — không được kẹt ở "Đang lưu…" (bản lỗi: `return` trần không đặt lại
    // `savingState` khi huỷ vì hết hạn 3s).
    assert.equal(screen.queryAllByText("Đang lưu…").length, 0);
  } finally {
    globalThis.fetch = original;
    clock.restore();
    cleanup();
  }
});

test("D30(c) — nộp thành công ⇒ KHÔNG PUT nào đứng SAU POST trong `calls` (kể cả khi POST chạy CHẬM >2s và đồng hồ debounce trôi qua NGAY LÚC POST đang bay), dòng trạng thái + ô soạn trống", async () => {
  // Review remediation H5 (Minor) — bản trước lấy mốc đếm PUT SAU KHI lịch sử đã tải lại xong (không
  // phải tại thời điểm POST), và POST trả về TỨC THÌ nên không có cửa sổ nào để quan sát; một PUT bắn
  // thẳng SAU POST (mutation `startPut("", "")` ngay sau reset, hoặc bản lỗi thật "POST chạy chậm 2s
  // ⇒ hẹn giờ tự lưu sống lại") vẫn XANH. Bản này (1) giữ POST TRÌ HOÃN để có cửa sổ quan sát, (2) cho
  // debounce trôi NGAY TRONG LÚC POST đang bay, và (3) khẳng định theo THỨ TỰ trong `calls` (không chỉ
  // đếm tổng), đúng chữ "0 PUT sau POST" của plan.
  const clock = fakeDraftClock();
  let luotDocLichSu = 0;
  let resolvePost!: () => void;
  const calls: { method: string; url: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      luotDocLichSu += 1;
      return json({
        success: true,
        next_cursor: null,
        data:
          luotDocLichSu === 1
            ? []
            : [submissionItem({ id: 9, attempt_no: 1, status: "submitted", submission_text: "bài làm" })],
      });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      return json({
        success: true,
        data: { submission_text: "bài làm", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" },
      });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      // TRÌ HOÃN — mô phỏng "POST chạy chậm" (upload file/mạng chậm), đủ để đồng hồ debounce trôi
      // qua NGAY TRONG LÚC POST đang bay (finding scenario 2).
      return new Promise<Response>((resolve) => {
        resolvePost = () =>
          resolve(
            json({
              success: true,
              data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
            }),
          );
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    // KHÔNG có PUT nào trong lúc bay (không bấm "Lưu nháp" trước) — `guiBai` đi thẳng vào
    // `submitAssignmentFlow`; POST đang TRÌ HOÃN — cho debounce trôi NGAY TRONG LÚC POST đang bay.
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 1));
    act(() => {
      clock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "PUT").length,
      0,
      "KHÔNG được có PUT nào bắn trong lúc POST đang bay, dù debounce đã trôi đủ 2 giây",
    );

    resolvePost();
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));

    // KHẲNG ĐỊNH THEO ĐÚNG THỨ TỰ TRONG `calls` — "0 PUT sau POST" của plan, không phải tổng số PUT
    // đếm SAU KHI lịch sử đã tải lại xong (mốc đó có thể trùng số cũ dù một PUT đã lọt qua giữa
    // chừng).
    const iPost = calls.findIndex((c) => c.method === "POST" && c.url === "/v1/assignments/501/submissions");
    assert.notEqual(iPost, -1);
    const putSauPost = calls.filter(
      (c, i) => i > iPost && c.method === "PUT" && c.url === "/v1/me/assignments/501/draft",
    );
    assert.equal(putSauPost.length, 0, `không được có PUT nào đứng SAU POST trong calls: ${JSON.stringify(calls)}`);

    const boxSau = await editorBox();
    assert.equal(boxSau.textContent, "");
    assert.equal((screen.getByLabelText("Link bài làm") as HTMLInputElement).value, "");
    assert.equal(screen.queryAllByText(/Đã lưu nháp lúc|Chưa lưu được|Đang lưu|nộp ở nơi khác/).length, 0);
    // Cho đồng hồ debounce trôi qua HẲN mốc 2 giây SAU KHI đã nộp xong — counterexample D30 nêu
    // ("reset ô soạn kích hoạt tự lưu"): một hẹn giờ debounce lỡ còn treo/lỡ được đặt lại lúc reset
    // sẽ bắn PUT Ở ĐÂY.
    act(() => {
      clock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "PUT").length,
      0,
      "không được có PUT nào bắn thêm sau khi đã nộp thành công, kể cả sau khi qua mốc debounce",
    );
    assert.equal(screen.queryAllByText(/Đã lưu nháp lúc|Chưa lưu được|Đang lưu/).length, 0);
  } finally {
    globalThis.fetch = original;
    clock.restore();
    cleanup();
  }
});

test("D30(c) follow-up — POST thành công đóng nháp NGAY cả khi R-06 reload còn treo: gõ liền sau đó không PUT stale/không cảnh báo", async () => {
  // Đây là cửa sổ khác với test D30(c) phía trên: POST ĐÃ thành công, nhưng R-06 chưa trả lịch sử
  // mới. Nếu mở lại autosave ở `finally` của guiBai trước khi reload settle, editor vừa mở khoá có
  // thể gửi attempts_seen cũ và server sẽ trả DRAFT_STALE giả.
  const clock = fakeDraftClock();
  const calls: { method: string; url: string }[] = [];
  let luotDocLichSu = 0;
  let resolveHistoryReload!: () => void;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      luotDocLichSu += 1;
      if (luotDocLichSu === 1) return json({ success: true, next_cursor: null, data: [] });
      return new Promise<Response>((resolve) => {
        resolveHistoryReload = () =>
          resolve(
            json({
              success: true,
              next_cursor: null,
              data: [submissionItem({ id: 9, attempt_no: 1, status: "needs_revision", submission_text: "bài làm" })],
            }),
          );
      });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) return json({ success: true, data: null });
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      return json({
        success: true,
        data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
      });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      return json(
        { success: false, error: { code: "DRAFT_STALE", message: "…", details: null, correlation_id: "c1" } },
        409,
      );
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 5 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 1));
    await waitFor(() => assert.equal(luotDocLichSu, 2, "POST xong phải bắt đầu reload R-06 nhưng chưa được settle"));

    // Đúng cửa sổ lỗi: POST đã resolved, R-06 thứ hai còn treo; gõ và để debounce trôi hết.
    await act(async () => {
      await userEvent.type(await editorBox(), "gõ cực nhanh");
    });
    act(() => {
      clock.advance(DRAFT_AUTOSAVE_DELAY_MS);
    });
    await Promise.resolve();
    assert.equal(calls.filter((c) => c.method === "PUT").length, 0, `không PUT sau POST: ${JSON.stringify(calls)}`);
    assert.equal(screen.queryAllByText(DRAFT_STALE_ELSEWHERE_MESSAGE).length, 0, "không được hiện DRAFT_STALE giả");

    resolveHistoryReload();
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
  } finally {
    globalThis.fetch = original;
    clock.restore();
    cleanup();
  }
});

test("D30(d.1) — 409 DRAFT_STALE cho PUT gửi TRƯỚC lúc bấm nộp của chính trang này ⇒ server đã đúng, IM LẶNG NGAY TỪ LÚC 409 VỀ (trước cả khi POST resolve), nộp bài vẫn tiếp tục", async () => {
  // Review remediation H5 (Important) — bản trước chỉ kiểm SAU khi "Lần 1" đã hiện, lúc đó nhánh
  // thành công đã tự `setSavingState("idle")` XOÁ mọi câu báo — mutation
  // `setSavingState(submittingRef.current ? "idle" : "stale")` → cố định `"stale"` (hiện lỗi cho 409
  // của CHÍNH lượt nộp) vẫn XANH vì assert chạy quá trễ. Giữ POST TRÌ HOÃN để kiểm ĐÚNG lúc 409 vừa
  // về — TRƯỚC khi POST resolve — mới có sức phân biệt.
  let luotDocLichSu = 0;
  const calls: { method: string; url: string }[] = [];
  let hoanTatPut!: () => void;
  let resolvePost!: () => void;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      luotDocLichSu += 1;
      return json({
        success: true,
        next_cursor: null,
        data: luotDocLichSu === 1 ? [] : [submissionItem({ id: 9, attempt_no: 1, status: "submitted" })],
      });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      return new Promise<Response>((resolve) => {
        hoanTatPut = () =>
          resolve(
            json(
              { success: false, error: { code: "DRAFT_STALE", message: "…", details: null, correlation_id: "c1" } },
              409,
            ),
          );
      });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      // TRÌ HOÃN — mở ra một cửa sổ để kiểm trạng thái ĐÚNG lúc 409 vừa về (POST đã được gửi nhưng
      // CHƯA resolve), trước khi nhánh thành công có cơ hội ghi đè `savingState` về "idle".
      return new Promise<Response>((resolve) => {
        resolvePost = () =>
          resolve(
            json({
              success: true,
              data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
            }),
          );
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "PUT").length, 1));

    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    assert.equal(
      calls.filter((c) => c.method === "POST").length,
      0,
      "chưa gửi POST — còn đang chờ PUT nháp gửi trước đó",
    );
    hoanTatPut();
    await waitFor(() =>
      assert.equal(calls.filter((c) => c.method === "POST").length, 1, "PUT về (dù 409) phải cho phép POST tiếp tục"),
    );

    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT NHẤT — ĐÚNG LÚC NÀY (POST đã gửi, CHƯA resolve): không được hiện
    // câu "nộp ở nơi khác" lẫn "Chưa lưu được", đúng lúc `startPut`'s catch vừa xử lý xong 409.
    assert.equal(
      screen.queryAllByText(/nộp ở nơi khác|Chưa lưu được/).length,
      0,
      "phải IM LẶNG NGAY khi 409 về (trước khi POST resolve) — không đợi tới lúc nộp xong mới đúng",
    );

    resolvePost();
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));
    // KHẲNG ĐỊNH PHỦ ĐỊNH — server đã đúng, không hiện câu "nộp ở nơi khác" lẫn "Chưa lưu được".
    assert.equal(screen.queryAllByText(/nộp ở nơi khác|Chưa lưu được/).length, 0);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("D30(d.2) — 409 DRAFT_STALE lúc KHÔNG có lượt nộp nào đang chạy ⇒ hiện ĐÚNG câu 'nộp ở nơi khác', và DỪNG HẲN tự lưu (gõ tiếp/bấm Lưu nháp không còn gửi PUT nào nữa)", async () => {
  const { calls, restore } = stubRoutes([
    submissionsEmpty,
    draftHandler(null),
    {
      match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
      respond: () => ({
        status: 409,
        body: { success: false, error: { code: "DRAFT_STALE", message: "…", details: null, correlation_id: "c1" } },
      }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "đang gõ");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Bài này vừa được nộp ở nơi khác — tải lại trang để xem.")));
    const soPutSauLan1 = calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length;
    assert.equal(soPutSauLan1, 1);
    // "Dừng tự lưu" — gõ tiếp + bấm "Lưu nháp" lại KHÔNG được gửi thêm PUT nào nữa.
    await act(async () => {
      await userEvent.type(box, " thêm nữa");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length,
      soPutSauLan1,
      "409 DRAFT_STALE phải dừng hẳn tự lưu — không gửi PUT nào nữa dù gõ tiếp/bấm 'Lưu nháp'",
    );
  } finally {
    restore();
    cleanup();
  }
});

test("D30(e) — body PUT nháp có `attempts_seen` = ĐÚNG số lượt lịch sử (R-06) đang hiển thị — ĐO Ở NHIỀU KÍCH THƯỚC lịch sử, không phải một hằng số trùng khớp fixture", async () => {
  // Review remediation H5 (Minor) — bản trước chỉ đo MỘT điểm dữ liệu (2 lượt); mutation
  // `attempts_seen: 2` (hardcode trùng số của fixture) vẫn XANH. Lặp qua NHIỀU kích thước lịch sử
  // (0, 1, 3) — một hằng số bất kỳ chỉ có thể trùng NHIỀU NHẤT một trong số đó.
  for (const soLuot of [0, 1, 3]) {
    const { calls, restore } = stubRoutes([
      {
        match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
        respond: () => ({
          status: 200,
          body: {
            success: true,
            next_cursor: null,
            data: Array.from({ length: soLuot }, (_, i) =>
              submissionItem({ id: i + 1, attempt_no: i + 1, status: "needs_revision" }),
            ),
          },
        }),
      },
      draftHandler(null),
      {
        match: (url, method) => method === "PUT" && url === "/v1/me/assignments/501/draft",
        respond: () => ({
          status: 200,
          body: { success: true, data: { submission_text: "sửa lại", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" } },
        }),
      },
    ]);
    try {
      // `max_attempts` đủ lớn cho MỌI `soLuot` thử ở đây — tránh `hetLuot` khoá form, không liên
      // quan tới điều đang canh (`attempts_seen`).
      await render(assignment({ max_attempts: 5 }));
      const box = await editorBox();
      await act(async () => {
        await userEvent.type(box, "sửa lại");
      });
      await act(async () => {
        await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
      });
      await waitFor(() =>
        assert.equal(calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length, 1),
      );
      const goiPut = calls.find((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft");
      assert.equal(
        goiPut?.jsonBody?.attempts_seen,
        soLuot,
        `soLuot=${soLuot}: attempts_seen phải = ${soLuot} (số lượt lịch sử ĐANG HIỂN THỊ): ${JSON.stringify(goiPut?.jsonBody)}`,
      );
    } finally {
      restore();
      cleanup();
    }
  }
});

test("D30(e.2) — nộp bài thành công ⇒ lượt lưu nháp KẾ TIẾP dùng SỐ MỚI (lịch sử vừa tải lại), không phải số CŨ trước khi nộp", async () => {
  // Review remediation H5 (Minor, D30 gạch 2 "nộp thành công thì dùng số mới") — không instrument
  // trước đây; kiểm bằng cách nộp bài (0 → 1 lượt), rồi lưu nháp LẦN NỮA và đọc lại `attempts_seen`.
  let luotDocLichSu = 0;
  const calls: { method: string; url: string; jsonBody: Record<string, unknown> | null }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let jsonBody: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") {
      try {
        jsonBody = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        jsonBody = null;
      }
    }
    calls.push({ method, url, jsonBody });
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/submissions")) {
      luotDocLichSu += 1;
      // Lượt ĐẦU rỗng (0 lượt); sau khi nộp, lịch sử có 1 dòng — dùng `needs_revision` (không
      // `submitted`) để form KHÔNG bị khoá bởi "đang có bài chờ chấm", cho phép lưu nháp lại ngay.
      return json({
        success: true,
        next_cursor: null,
        data: luotDocLichSu === 1 ? [] : [submissionItem({ id: 9, attempt_no: 1, status: "needs_revision", submission_text: "bài làm" })],
      });
    }
    if (method === "GET" && url.startsWith("/v1/me/assignments/501/draft")) {
      return json({ success: true, data: null });
    }
    if (method === "POST" && url === "/v1/assignments/501/submissions") {
      return json({
        success: true,
        data: { submissionId: "9", attemptNo: 1, status: "submitted", isLate: false, submittedAt: "2026-09-15T10:00:00.000Z" },
      });
    }
    if (method === "PUT" && url === "/v1/me/assignments/501/draft") {
      return json({
        success: true,
        data: { submission_text: "bài mới", external_url: null, updated_at: "2026-09-12T09:05:00.000Z" },
      });
    }
    throw new Error(`không khớp route: ${method} ${url}`);
  }) as typeof fetch;

  try {
    await render(assignment({ max_attempts: 5 }));
    const box = await editorBox();
    await act(async () => {
      await userEvent.type(box, "bài làm");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /Nộp bài/ }));
    });
    await waitFor(() => assert.ok(screen.getByText("Lần 1")));

    // Sau khi nộp thành công (lịch sử vừa tải lại có 1 dòng): gõ và lưu nháp lại — `attempts_seen`
    // phải dùng SỐ MỚI (1), không phải 0 (số TRƯỚC khi nộp, đã lạc hậu).
    const boxSau = await editorBox();
    await act(async () => {
      await userEvent.type(boxSau, "bài mới");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Lưu nháp" }));
    });
    await waitFor(() =>
      assert.equal(calls.filter((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft").length, 1),
    );
    const goiPut = calls.find((c) => c.method === "PUT" && c.url === "/v1/me/assignments/501/draft");
    assert.equal(
      goiPut?.jsonBody?.attempts_seen,
      1,
      `phải dùng số MỚI (1 lượt, ngay sau khi vừa nộp) chứ không phải 0: ${JSON.stringify(goiPut?.jsonBody)}`,
    );
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("§42 gạch 18: nút chính 'Nộp bài' cao 52px (primary theo Figma), không còn min-h-11", async () => {
  const { restore } = stubRoutes([
    {
      match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
      respond: () => ({ status: 200, body: { success: true, next_cursor: null, data: [] } }),
    },
  ]);
  try {
    await render(assignment({ max_attempts: 3 }));
    await waitFor(() => assert.ok(screen.getByText("Chưa nộp lần nào.")));
    const nut = screen.getByRole("button", { name: /Nộp bài/ });
    assert.match(nut.className, /min-h-\[var\(--hnca-control-lg\)\]/);
    assert.doesNotMatch(nut.className, /\bmin-h-11\b/);
  } finally {
    restore();
    cleanup();
  }
});

for (const [trangThai, nhan] of [["submitted", "Đang chờ chấm"], ["needs_revision", "Cần nộp lại"], ["passed", "Đạt"]] as const) {
  test(`nộp lại khi đang chờ chấm: nhãn đầu trang theo bản thay (${trangThai}), không theo bản superseded cùng lượt`, async () => {
    const { restore } = stubRoutes([
      {
        match: (url, method) => method === "GET" && url.startsWith("/v1/me/assignments/501/submissions"),
        respond: () => ({
          status: 200,
          body: {
            success: true,
            next_cursor: null,
            data: [
              submissionItem({ id: 1, attempt_no: 1, status: "superseded" }),
              submissionItem({ id: 2, attempt_no: 1, status: trangThai }),
            ],
          },
        }),
      },
    ]);
    try {
      await act(async () => {
        renderWithRouter(<AssignmentSection assignment={assignment({ max_attempts: 10 })} timezone={TZ} cohortId={COHORT_ID} compactHistory statusFirst />);
      });
      await waitFor(() => assert.ok(screen.getByText("Đã thay bằng bản sau")));
      const dauTrang = screen.getByTestId("assignment-status").textContent ?? "";
      assert.ok(dauTrang.startsWith(nhan), dauTrang);
    } finally {
      restore();
      cleanup();
    }
  });
}
