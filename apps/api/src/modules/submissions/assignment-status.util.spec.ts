import { computeAssignmentStatus } from "./assignment-status.util";

/**
 * Test bảng cho `computeAssignmentStatus` — Acceptance row `PLAN-web-hoc-vien-A-api` Việc 2:
 * "`status`/`is_overdue` đúng quanh hạn (T2) | unit bảng hàm status | So `deadline` bằng `>=`
 * thay vì `>` hoặc so chuỗi ngày theo múi giờ máy". `now` CỐ ĐỊNH (tham số của hàm thuần), không
 * `new Date()` — mọi ca đều quyết định được bằng mắt, không phụ thuộc đồng hồ máy chạy test.
 */
const NOW = new Date("2026-09-10T12:00:00.000Z");
const PAST = new Date("2026-09-10T11:00:00.000Z"); // 1h TRƯỚC now — đã quá hạn
const FUTURE = new Date("2026-09-10T13:00:00.000Z"); // 1h SAU now — chưa tới hạn

describe("computeAssignmentStatus — bảng trạng thái R-05", () => {
  // Nộp muộn (lần nộp có `is_late = true`) vẫn là `submitted`: hàm không đọc `is_late`, chỉ đọc
  // `latestStatus` — ca "submitted muộn" chính là ca `submitted` + deadline đã qua ở bảng dưới.

  it.each([
    ["passed, deadline đã qua -> passed (KHÔNG phải overdue)", "passed" as const, PAST, "passed"],
    ["passed, deadline null -> passed", "passed" as const, null, "passed"],
    ["passed, deadline chưa tới -> passed", "passed" as const, FUTURE, "passed"],
    // Nộp đúng hạn rồi hạn trôi qua mà chưa chấm: vẫn là "đang chờ chấm", không thành quá hạn.
    ["submitted, deadline đã qua -> submitted (KHÔNG phải overdue)", "submitted" as const, PAST, "submitted"],
    ["submitted, deadline chưa tới -> submitted", "submitted" as const, FUTURE, "submitted"],
    ["submitted, deadline null -> submitted", "submitted" as const, null, "submitted"],
    [
      "needs_revision, deadline đã qua -> needs_revision (KHÔNG phải overdue)",
      "needs_revision" as const,
      PAST,
      "needs_revision",
    ],
    [
      "needs_revision, deadline chưa tới -> needs_revision",
      "needs_revision" as const,
      FUTURE,
      "needs_revision",
    ],
    ["needs_revision, deadline null -> needs_revision", "needs_revision" as const, null, "needs_revision"],
    ["chưa nộp (null), deadline đã qua -> overdue", null, PAST, "overdue"],
    ["chưa nộp, deadline chưa tới -> open", null, FUTURE, "open"],
    ["chưa nộp, deadline null -> open (không có hạn thì không bao giờ quá hạn)", null, null, "open"],
    // Biên `>` nghiêm ngặt — deadline ĐÚNG BẰNG now chưa overdue.
    [
      "chưa nộp, deadline ĐÚNG BẰNG now -> open, KHÔNG overdue (biên `>` nghiêm ngặt)",
      null,
      NOW,
      "open",
    ],
    [
      "submitted, deadline ĐÚNG BẰNG now -> submitted, KHÔNG overdue",
      "submitted" as const,
      NOW,
      "submitted",
    ],
  ] as const)("%s", (_label, latestStatus, deadline, expected) => {
    expect(computeAssignmentStatus({ latestStatus, deadline, now: NOW })).toBe(expected);
  });

  // Mutation check trực tiếp trên Counterexample của Acceptance row: mô phỏng mutant đổi `>`
  // thành `>=` ngay tại phép so sánh, chứng minh ca biên "deadline === now" ở trên THẬT SỰ phân
  // biệt được đúng/sai — nếu ai gỡ `>` thành `>=`, ca biên phải đỏ.
  it("MUTATION CHECK: mutant `>=` sẽ báo overdue sai ở ca biên deadline===now, code thật (`>`) thì không", () => {
    const mutantIsOverdue = NOW >= NOW; // mô phỏng `deadline !== null && now >= deadline`
    expect(mutantIsOverdue).toBe(true); // mutant coi ca biên là overdue — SAI
    expect(computeAssignmentStatus({ latestStatus: null, deadline: NOW, now: NOW })).toBe("open");
  });

  it("chuỗi ngày lệch múi giờ KHÔNG được so bằng string — hàm chỉ nhận Date, tự Date lo phép so `>` đúng UTC", () => {
    // Cùng một khoảnh khắc UTC nhưng viết bằng hai offset khác nhau — nếu ai đó thoái hoá hàm
    // thành so sánh CHUỖI ISO thay vì `Date`, hai giá trị này lệch ký tự nhưng vẫn phải cho
    // CÙNG kết quả (không overdue) vì cùng một mốc thời gian tuyệt đối.
    const sameInstantPlus7 = new Date("2026-09-10T19:00:00.000+07:00");
    expect(sameInstantPlus7.getTime()).toBe(NOW.getTime());
    expect(
      computeAssignmentStatus({ latestStatus: null, deadline: sameInstantPlus7, now: NOW }),
    ).toBe("open");
  });
});
