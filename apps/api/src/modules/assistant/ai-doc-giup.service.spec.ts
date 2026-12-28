import { SubmissionDailyCounter } from "./ai-doc-giup.service";

describe("SubmissionDailyCounter (trần lượt/bài/ngày)", () => {
  it("đủ trần trong ngày ⇒ từ chối; bài khác vẫn còn lượt", () => {
    const counter = new SubmissionDailyCounter(3);
    expect([1, 2, 3, 4].map(() => counter.tryReserve(7n, "2026-10-04"))).toEqual([true, true, true, false]);
    expect(counter.tryReserve(8n, "2026-10-04")).toBe(true);
  });

  it("sang ngày mới thì đếm lại từ 0", () => {
    const counter = new SubmissionDailyCounter(1);
    expect(counter.tryReserve(7n, "2026-10-04")).toBe(true);
    expect(counter.tryReserve(7n, "2026-10-04")).toBe(false);
    expect(counter.tryReserve(7n, "2026-10-05")).toBe(true);
  });

  it("release trả đúng một lượt, không xuống dưới 0, không đụng ngày khác", () => {
    const counter = new SubmissionDailyCounter(1);
    expect(counter.tryReserve(7n, "2026-10-04")).toBe(true);
    counter.release(7n, "2026-10-04");
    counter.release(7n, "2026-10-04");
    expect(counter.tryReserve(7n, "2026-10-04")).toBe(true);
    expect(counter.tryReserve(7n, "2026-10-04")).toBe(false);
    counter.release(7n, "2026-10-03");
    expect(counter.tryReserve(7n, "2026-10-04")).toBe(false);
  });

  it("ngày chỉ tiến: request ngày cũ xen giữa các request ngày mới không xoá số lượt ⇒ không quá trần", () => {
    const counter = new SubmissionDailyCounter(3);
    const moi = "2026-10-05";
    const cu = "2026-10-04";
    const granted = [moi, cu, moi, cu, moi, moi, cu, moi].filter((day) => counter.tryReserve(7n, day));
    expect(granted).toHaveLength(3);
    expect(counter.tryReserve(7n, moi)).toBe(false);
  });

  it("release ngày cũ sau khi đã sang ngày mới không trả lượt vào ngày mới", () => {
    const counter = new SubmissionDailyCounter(3);
    const moi = "2026-10-05";
    const cu = "2026-10-04";
    expect(counter.tryReserve(7n, cu)).toBe(true);
    expect([1, 2, 3].map(() => counter.tryReserve(7n, moi))).toEqual([true, true, true]);
    counter.release(7n, cu);
    expect(counter.tryReserve(7n, moi)).toBe(false);
    // Request ngày cũ tới sau khi đã sang ngày mới, rồi hoàn trả: vẫn không vượt trần ngày mới.
    expect(counter.tryReserve(7n, cu)).toBe(false);
    counter.release(7n, cu);
    expect(counter.tryReserve(7n, moi)).toBe(false);
  });
});
