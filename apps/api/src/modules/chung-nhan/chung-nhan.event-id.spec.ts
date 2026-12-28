import { createHash } from "node:crypto";
import { chungNhanEventId } from "./chung-nhan.event-id";

describe("chungNhanEventId", () => {
  it("ổn định theo khoá: cùng id ⇒ cùng UUID, khác id ⇒ khác UUID, đúng dạng UUID v5", () => {
    expect(chungNhanEventId(11n)).toBe(chungNhanEventId(11n));
    expect(chungNhanEventId(11n)).not.toBe(chungNhanEventId(12n));
    expect(chungNhanEventId(11n)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("tính từ chuỗi chung_nhan:{id}, không phải từ giá trị khác", () => {
    const digest = createHash("sha256").update("chung_nhan:11").digest("hex");
    expect(chungNhanEventId(11n).replaceAll("-", "").slice(0, 12)).toBe(digest.slice(0, 12));
  });
});
