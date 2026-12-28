import {
  computeIdempotencyRequestHash,
  resolveActorScope,
  type CanonicalRequestHashInput,
} from "./hash.util";

/**
 * Gate: SPEC-api §19.2 IDEMP-HASH-01..03.
 * Test viết TRƯỚC implementation cho nhóm CAS Idempotency (RESUME §5.1) —
 * file này khoá lại đúng semantics của canonical hash formula §9.1/§9.1b
 * trước khi Phase 2+ domain modules bắt đầu dùng nó.
 */
describe("computeIdempotencyRequestHash", () => {
  const botActorScope = resolveActorScope({
    channel: "bot",
    telegramUserId: "987654321",
    telegramChatId: "-1001987654321",
    messageThreadId: "0",
  });

  const baseInput: CanonicalRequestHashInput = {
    method: "post",
    canonicalRoute: "/v1/bot/escalations/:id/messages",
    pathParams: { id: "123" },
    queryParams: { a: "1", b: "2" },
    actorScope: botActorScope,
    body: { text: "hello" },
  };

  it("IDEMP-HASH-01: sorted query params order-independent", () => {
    const hashAB = computeIdempotencyRequestHash({
      ...baseInput,
      queryParams: { a: "1", b: "2" },
    });
    const hashBA = computeIdempotencyRequestHash({
      ...baseInput,
      queryParams: { b: "2", a: "1" },
    });

    expect(hashAB).toBe(hashBA);
  });

  it("IDEMP-HASH-02: khác Telegram chat/thread => hash khác", () => {
    const original = computeIdempotencyRequestHash(baseInput);

    const differentChat = computeIdempotencyRequestHash({
      ...baseInput,
      actorScope: resolveActorScope({
        channel: "bot",
        telegramUserId: "987654321",
        telegramChatId: "-1009999999999", // chat khác
        messageThreadId: "0",
      }),
    });

    const differentThread = computeIdempotencyRequestHash({
      ...baseInput,
      actorScope: resolveActorScope({
        channel: "bot",
        telegramUserId: "987654321",
        telegramChatId: "-1001987654321",
        messageThreadId: "42", // thread khác
      }),
    });

    expect(differentChat).not.toBe(original);
    expect(differentThread).not.toBe(original);
    expect(differentChat).not.toBe(differentThread);
  });

  it("IDEMP-HASH-03: khác path params => hash khác", () => {
    const original = computeIdempotencyRequestHash(baseInput);
    const differentPathParam = computeIdempotencyRequestHash({
      ...baseInput,
      pathParams: { id: "999" },
    });

    expect(differentPathParam).not.toBe(original);
  });

  it("canonical route case + method case không ảnh hưởng hash (đã chuẩn hoá)", () => {
    const lower = computeIdempotencyRequestHash(baseInput);
    const upperVariant = computeIdempotencyRequestHash({
      ...baseInput,
      method: "POST",
      canonicalRoute: "/V1/Bot/Escalations/:id/Messages",
    });

    expect(lower).toBe(upperVariant);
  });

  it("body key order không ảnh hưởng hash (CanonicalJSON sort đệ quy)", () => {
    const a = computeIdempotencyRequestHash({
      ...baseInput,
      body: { x: 1, y: { b: 2, a: 1 } },
    });
    const b = computeIdempotencyRequestHash({
      ...baseInput,
      body: { y: { a: 1, b: 2 }, x: 1 },
    });

    expect(a).toBe(b);
  });
});

describe("resolveActorScope", () => {
  it("web scope dùng internal user id, không dùng auth_user_id", () => {
    expect(resolveActorScope({ channel: "web", internalUserId: "42" })).toBe(
      "web:42",
    );
  });

  it("web anonymous scope hash client idempotency key, không lưu plaintext", () => {
    const scope = resolveActorScope({
      channel: "web_anonymous",
      clientIdempotencyKey: "client-key-abc",
    });

    expect(scope.startsWith("anon:")).toBe(true);
    expect(scope).not.toContain("client-key-abc");
  });
});
