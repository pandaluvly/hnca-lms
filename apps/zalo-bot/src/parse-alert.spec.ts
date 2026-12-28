import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ParseAlertTracker } from "./parse-alert.js";

/**
 * Test cho nợ N8. Điều PHẢI chứng minh được, không phải "chạy không lỗi":
 * ngưỡng PHÂN BIỆT được ca vô hại (1 sticker lạ) với ca thảm hoạ (mất lưu lượng).
 * Thời gian tiêm qua `now` — không `sleep`, không phụ thuộc đồng hồ thật.
 */
describe("ParseAlertTracker — ngưỡng cảnh báo parse-fail (N8)", () => {
  const cfg = { consecutiveThreshold: 3, windowMs: 15 * 60_000, minSamples: 10, failRatio: 0.5 };

  function fixedClock(start = 1_000_000) {
    let t = start;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  }

  it("CA B — 1 tin lạ lẻ KHÔNG réo (đây là lý do không dùng ngưỡng tỉ lệ trần)", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    tracker.recordFailure();
    assert.equal(tracker.shouldAlert(), false);
    // 100% fail nhưng chỉ 1 mẫu — nếu chỗ này đỏ thì mọi sticker sẽ réo Telegram.
    assert.equal(tracker.snapshot().windowFailures, 1);
  });

  it("CA B — 2 fail liên tiếp vẫn CHƯA réo (ngưỡng là 3, không phải 'có fail là báo')", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    tracker.recordFailure();
    tracker.recordFailure();
    assert.equal(tracker.shouldAlert(), false);
  });

  it("CA A/C1 — 3 fail LIÊN TIẾP thì réo, kể cả khi chưa đủ số mẫu của C2", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    tracker.recordFailure();
    tracker.recordFailure();
    tracker.recordFailure();
    const snap = tracker.snapshot();
    assert.equal(snap.alerting, true);
    // Đây chính là khe mà ngưỡng tỉ lệ đơn thuần bỏ lọt: lớp nhỏ, 3 mẫu < 10.
    assert.ok(snap.windowSamples < cfg.minSamples);
    assert.match(snap.reason ?? "", /LIEN TIEP/);
  });

  it("1 lần thành công XOÁ chuỗi C1 — 2 fail, 1 ok, 2 fail vẫn không réo", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    tracker.recordFailure();
    tracker.recordFailure();
    tracker.recordSuccess();
    tracker.recordFailure();
    tracker.recordFailure();
    assert.equal(tracker.shouldAlert(), false);
    assert.equal(tracker.snapshot().consecutiveFailures, 2);
  });

  it("CA A/C2 — lưu lượng cao xen kẽ: C1 KHÔNG BAO GIỜ đủ 3, nhưng tỉ lệ 50% thì réo", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    // fail,ok,fail,ok... — chuỗi liên tiếp tối đa luôn = 1.
    for (let i = 0; i < 12; i += 1) {
      if (i % 2 === 0) tracker.recordFailure();
      else tracker.recordSuccess();
      clock.advance(10_000);
    }
    const snap = tracker.snapshot();
    assert.equal(snap.consecutiveFailures <= 1, true, "C1 phải không đủ — nếu đủ thì test này vô nghĩa");
    assert.equal(snap.alerting, true);
    assert.match(snap.reason ?? "", /parse-fail trong/);
  });

  it("C2 KHÔNG kích hoạt khi chưa đủ số mẫu tối thiểu, dù tỉ lệ 100%", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker({ ...cfg, consecutiveThreshold: 99 }, clock.now);
    for (let i = 0; i < 9; i += 1) {
      tracker.recordFailure();
      clock.advance(1_000);
    }
    const snap = tracker.snapshot();
    assert.equal(snap.windowSamples, 9);
    assert.equal(snap.alerting, false);
  });

  it("cửa sổ TRƯỢT thật: fail cũ hơn windowMs bị loại, không réo oan", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker({ ...cfg, consecutiveThreshold: 99 }, clock.now);
    for (let i = 0; i < 12; i += 1) tracker.recordFailure();
    assert.equal(tracker.shouldAlert(), true);
    // Một nhịp heartbeat đã đẩy `down` THÀNH CÔNG và xoá chốt — mô phỏng đúng
    // vòng đời thật (đọc và xoá là hai bước tách rời).
    tracker.clearLatch(tracker.snapshot().latchId ?? 0);
    clock.advance(cfg.windowMs + 1);
    const snap = tracker.snapshot();
    assert.equal(snap.windowSamples, 0, "mẫu quá hạn phải bị loại khỏi cửa sổ");
    assert.equal(snap.alerting, false);
  });

  it("HỒI PHỤC đúng kịch bản diễn tập: 3 fail -> đỏ, 1 tin tốt -> xanh lại", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    tracker.recordFailure();
    tracker.recordFailure();
    tracker.recordFailure();
    assert.equal(tracker.shouldAlert(), true);
    tracker.clearLatch(tracker.snapshot().latchId ?? 0); // nhịp heartbeat đã đẩy `down` thành công
    tracker.recordSuccess();
    // 4 mẫu < minSamples nên C2 không giữ đỏ; C1 đã bị xoá => phải xanh.
    assert.equal(tracker.shouldAlert(), false);
  });

  it("CHỐT: ngưỡng chạm rồi hồi phục NGAY giữa hai nhịp vẫn phải réo đúng 1 lần", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(cfg, clock.now);
    tracker.recordFailure();
    tracker.recordFailure();
    tracker.recordFailure();
    tracker.recordSuccess(); // tin tốt lọt vào TRƯỚC khi heartbeat kịp nhìn

    // Nhịp đầu tiên sau đó PHẢI thấy đỏ — nếu không, cảnh báo bị nuốt.
    const first = tracker.snapshot();
    assert.equal(first.alerting, true);
    assert.match(first.reason ?? "", /giua hai nhip/);

    // ĐỌC KHÔNG ĐƯỢC XOÁ: nếu push thất bại, nhịp sau vẫn phải thấy đỏ.
    assert.equal(tracker.snapshot().alerting, true, "doc lai van phai do khi chua xoa chot");

    // Chỉ khi push `down` thành công mới xoá — rồi mới được xanh lại.
    tracker.clearLatch(tracker.snapshot().latchId ?? 0);
    assert.equal(tracker.snapshot().alerting, false, "chot khong duoc ket do vinh vien");
  });

  it("HỒI PHỤC không dễ dãi: C2 còn vượt thì 1 tin tốt KHÔNG đủ để xanh", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker({ ...cfg, consecutiveThreshold: 99 }, clock.now);
    for (let i = 0; i < 12; i += 1) {
      tracker.recordFailure();
      clock.advance(1_000);
    }
    tracker.recordSuccess();
    assert.equal(tracker.shouldAlert(), true, "12/13 vẫn vượt 50% — một tin lọt qua không chứng minh đã lành");
  });

  it("env sai kiểu KHÔNG được lọt vào ngưỡng (tiền lệ setInterval(NaN))", () => {
    const clock = fixedClock();
    const tracker = new ParseAlertTracker(
      { consecutiveThreshold: Number.NaN, failRatio: 5, minSamples: 0 },
      clock.now,
    );
    tracker.recordFailure();
    tracker.recordFailure();
    // consecutiveThreshold NaN -> rơi về mặc định 3, nên 2 fail chưa được réo.
    assert.equal(tracker.shouldAlert(), false);
    tracker.recordFailure();
    assert.equal(tracker.shouldAlert(), true);
  });
});
