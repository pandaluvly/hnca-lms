import { HncaException } from "../exceptions/hnca.exception";
import { decodeCursor, encodeCursor } from "./cursor.util";

/**
 * Gate: `SPEC-web.md` §8b.1 (cursor format), `READ-PAGE-03`
 * (`docs/spec/SPEC-web.md:1525`, áp cho R-38 ở `.ai/PLAN-audit-trail-phase3c.md` §3).
 */
describe("cursor.util (SPEC-web §8b.1)", () => {
  it("round-trip: encode rồi decode ra đúng id ban đầu", () => {
    const encoded = encodeCursor({ id: 123n });
    expect(decodeCursor(encoded)).toEqual({ id: 123n });
  });

  it("encode dùng base64url (không có +, /, hay padding =)", () => {
    // id lớn để tăng khả năng payload JSON chứa ký tự cần base64url-encode.
    const encoded = encodeCursor({ id: 999999999n });
    expect(encoded).not.toMatch(/[+/=]/);
  });

  it("READ-PAGE-03: base64 hỏng => VALIDATION_FAILED, không throw lỗi khác", () => {
    expect(() => decodeCursor("!!!not-base64!!!")).toThrow(HncaException);
    try {
      decodeCursor("!!!not-base64!!!");
    } catch (err) {
      expect((err as HncaException).code).toBe("VALIDATION_FAILED");
    }
  });

  it("READ-PAGE-03: JSON invalid sau khi decode base64 => VALIDATION_FAILED", () => {
    const garbage = Buffer.from("not json at all", "utf8").toString(
      "base64url",
    );
    expect(() => decodeCursor(garbage)).toThrow(HncaException);
  });

  it("READ-PAGE-03: thiếu key id => VALIDATION_FAILED", () => {
    const noId = Buffer.from(JSON.stringify({ foo: 1 }), "utf8").toString(
      "base64url",
    );
    expect(() => decodeCursor(noId)).toThrow(HncaException);
  });

  it("READ-PAGE-03: id không phải số nguyên dương => VALIDATION_FAILED", () => {
    const stringId = Buffer.from(
      JSON.stringify({ id: "123" }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeCursor(stringId)).toThrow(HncaException);

    const negativeId = Buffer.from(
      JSON.stringify({ id: -5 }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeCursor(negativeId)).toThrow(HncaException);

    const zeroId = Buffer.from(JSON.stringify({ id: 0 }), "utf8").toString(
      "base64url",
    );
    expect(() => decodeCursor(zeroId)).toThrow(HncaException);

    const floatId = Buffer.from(
      JSON.stringify({ id: 1.5 }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeCursor(floatId)).toThrow(HncaException);
  });
});
