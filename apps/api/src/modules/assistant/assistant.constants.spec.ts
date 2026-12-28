import {
  ASSISTANT_CONTEXT_MAX_CHARS,
  ASSISTANT_CONTEXT_MAX_TURNS,
  ASSISTANT_CONTEXT_WINDOW_MS,
  ASSISTANT_MAX_STEPS,
  ASSISTANT_SYSTEM_DAILY_BUDGET_USD_MICROS,
  ASSISTANT_TURN_MAX_CHARS,
  ASSISTANT_USER_DAILY_LIMIT,
  computeCostUsdMicros,
  usageDayColumnValue,
  vnDateString,
} from "./assistant.constants";

describe("computeCostUsdMicros — acceptance row 7 (contract §3/§8.1: $2/$10 per 1M token)", () => {
  it("tính đúng bằng MỘT constant giá — input 1000 token, output 100 token", () => {
    // $2/1M input = 2 micro-USD/token, $10/1M output = 10 micro-USD/token.
    // 1000*2 + 100*10 = 2000 + 1000 = 3000 micro-USD ($0.003).
    expect(computeCostUsdMicros(1000, 100)).toBe(3000n);
  });

  /**
   * Input/output KHÔNG ĐỐI XỨNG có chủ đích (10 vs 1) — nếu implementation hoán đổi giá
   * input/output (mutation "swap input/output price"), kết quả 10*10 + 1*2 = 102 khác hẳn
   * 10*2 + 1*10 = 30, nên test này chắc chắn đỏ khi bị hoán đổi.
   */
  it("phát hiện được hoán đổi giá input/output — số liệu bất đối xứng", () => {
    expect(computeCostUsdMicros(10, 1)).toBe(30n);
  });

  it("0 token vào/ra ⇒ 0 chi phí", () => {
    expect(computeCostUsdMicros(0, 0)).toBe(0n);
  });
});

describe("vnDateString — ngày Asia/Ho_Chi_Minh bằng offset cố định +7h (acceptance row 2)", () => {
  it("giữa ngày VN, UTC và VN date trùng nhau", () => {
    expect(vnDateString(new Date("2026-01-10T10:00:00.000Z"))).toBe("2026-01-10");
  });

  /**
   * 17:00:00.000 UTC = 00:00:00.000 giờ VN NGÀY KẾ TIẾP — đúng ranh giới acceptance row 2 yêu
   * cầu kiểm ("test the 17:00 UTC boundary"). Ngay TRƯỚC mốc này (16:59:59.999Z) vẫn thuộc ngày
   * VN cũ; TỪ mốc này trở đi là ngày VN mới. Một implementation tính ngày bằng UTC trần
   * (`now.toISOString().slice(0,10)`) sẽ báo cả hai mốc CÙNG một ngày UTC, nên hai assertion
   * (dòng dưới và test kế tiếp) phải trả về HAI giá trị khác nhau để phân biệt được điều đó.
   */
  it("16:59:59.999 UTC vẫn là ngày VN cũ", () => {
    expect(vnDateString(new Date("2026-01-10T16:59:59.999Z"))).toBe("2026-01-10");
  });

  it("17:00:00.000 UTC đã sang ngày VN mới", () => {
    expect(vnDateString(new Date("2026-01-10T17:00:00.000Z"))).toBe("2026-01-11");
  });
});

describe("usageDayColumnValue", () => {
  it("dựng Date UTC-midnight khớp vnDateString — dùng để so sánh cột DATE", () => {
    const d = usageDayColumnValue(new Date("2026-01-10T17:00:00.000Z"));
    expect(d.toISOString()).toBe("2026-01-11T00:00:00.000Z");
  });
});

describe("Ba trần (contract §8.1)", () => {
  it("giữ đúng số Panda đã chốt 16/09", () => {
    expect(ASSISTANT_USER_DAILY_LIMIT).toBe(30);
    expect(ASSISTANT_SYSTEM_DAILY_BUDGET_USD_MICROS).toBe(10_000_000n);
    expect(ASSISTANT_MAX_STEPS).toBe(6);
  });
});

describe("trần ngữ cảnh hội thoại (`.ai/DR-assistant-lich-su-hoi-thoai.md` §2c)", () => {
  it("24 giờ, 20 lượt, 8.000 ký tự; cận cột noi_dung 8.000", () => {
    expect(ASSISTANT_CONTEXT_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    expect(ASSISTANT_CONTEXT_MAX_TURNS).toBe(20);
    expect(ASSISTANT_CONTEXT_MAX_CHARS).toBe(8000);
    expect(ASSISTANT_TURN_MAX_CHARS).toBe(8000);
  });
});
