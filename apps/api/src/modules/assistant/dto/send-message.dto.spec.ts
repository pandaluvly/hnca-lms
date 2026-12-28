import { sendAssistantMessageBodySchema } from "./send-message.dto";

/**
 * Acceptance row 1 (contract §2/§7 quyết định 2, Zero Authority) — trường thừa
 * (`user_id`/`hoc_vien_id`/`cohort_id`) phải bị từ chối, không lặng lẽ bỏ qua. Mutation cần
 * chặn: "drop `.strict()`".
 */
describe("sendAssistantMessageBodySchema", () => {
  it("chấp nhận body hợp lệ", () => {
    const result = sendAssistantMessageBodySchema.safeParse({ message: "Bài 3 nộp ở đâu?" });
    expect(result.success).toBe(true);
  });

  it.each(["user_id", "hoc_vien_id", "cohort_id"])(
    "từ chối body có trường thừa %s (Zero Authority)",
    (extraField) => {
      const result = sendAssistantMessageBodySchema.safeParse({
        message: "hỏi hộ bạn khác",
        [extraField]: 999,
      });
      expect(result.success).toBe(false);
    },
  );

  it("trim message trước khi kiểm độ dài", () => {
    const result = sendAssistantMessageBodySchema.safeParse({ message: "  xin chào  " });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.message).toBe("xin chào");
  });

  it("từ chối message rỗng (sau trim)", () => {
    const result = sendAssistantMessageBodySchema.safeParse({ message: "   " });
    expect(result.success).toBe(false);
  });

  it("từ chối message quá 2000 ký tự", () => {
    const result = sendAssistantMessageBodySchema.safeParse({ message: "a".repeat(2001) });
    expect(result.success).toBe(false);
  });

  it("chấp nhận message đúng 2000 ký tự", () => {
    const result = sendAssistantMessageBodySchema.safeParse({ message: "a".repeat(2000) });
    expect(result.success).toBe(true);
  });

  it("từ chối thiếu field message", () => {
    const result = sendAssistantMessageBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });
});
