import type { NextFunction, Request, Response } from "express";
import {
  CORRELATION_ID_HEADER,
  CorrelationIdMiddleware,
  type RequestWithCorrelationId,
} from "./correlation-id.middleware";

/**
 * Test cho fix §11.4 vòng 4 (2026-08-25, `KNOWN_ISSUES.md` — "correlation-id
 * middleware chấp nhận header client KHÔNG validate"). Phát hiện qua review
 * độc lập (`mcp__fleet__review_diff`, job `1399526aad95`) khi sửa
 * `HncaExceptionFilter`: middleware này TRƯỚC ĐÂY chấp nhận NGUYÊN VẸN bất
 * kỳ chuỗi nào client gửi trong header `x-correlation-id`, và giá trị đó bị
 * log thẳng ở ≥5 nơi khác (`HncaExceptionFilter`, `CorrelationIdInterceptor`,
 * `notifications.service.ts`, `bot-gateway-ingress.service.ts`,
 * `escalations.service.ts`) — vá từng nơi log không xuể, nên vá tại NGUỒN.
 */
function makeReqResNext(
  headerValue: string | undefined,
): { req: Request; res: Response; next: NextFunction; setHeader: jest.Mock } {
  const setHeader = jest.fn();
  const req = {
    header: (name: string) =>
      name.toLowerCase() === CORRELATION_ID_HEADER ? headerValue : undefined,
  } as unknown as Request;
  const res = { setHeader } as unknown as Response;
  const next = jest.fn();
  return { req, res, next, setHeader };
}

describe("CorrelationIdMiddleware — validate header client (§11.4 fix, 2026-08-25)", () => {
  it("không có header -> tự sinh UUID v4 hợp lệ", () => {
    const middleware = new CorrelationIdMiddleware();
    const { req, res, next, setHeader } = makeReqResNext(undefined);

    middleware.use(req, res, next);

    const correlationId = (req as RequestWithCorrelationId).correlationId;
    expect(correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(setHeader).toHaveBeenCalledWith(CORRELATION_ID_HEADER, correlationId);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("header hợp lệ (UUID) -> giữ nguyên giá trị client gửi (tôn trọng trace xuyên dịch vụ)", () => {
    const middleware = new CorrelationIdMiddleware();
    const validId = "550e8400-e29b-41d4-a716-446655440000";
    const { req, res, next, setHeader } = makeReqResNext(validId);

    middleware.use(req, res, next);

    expect((req as RequestWithCorrelationId).correlationId).toBe(validId);
    expect(setHeader).toHaveBeenCalledWith(CORRELATION_ID_HEADER, validId);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("header khác định dạng UUID nhưng đúng charset opaque (vd trace-id hệ ngoài) -> vẫn được giữ", () => {
    const middleware = new CorrelationIdMiddleware();
    const externalTraceId = "req-abc123.trace-XYZ_789";
    const { req, res, next } = makeReqResNext(externalTraceId);

    middleware.use(req, res, next);

    expect((req as RequestWithCorrelationId).correlationId).toBe(externalTraceId);
  });

  it("header chứa ký tự xuống dòng (log injection) -> BỊ TỪ CHỐI, tự sinh UUID mới thay vì giữ nguyên", () => {
    const middleware = new CorrelationIdMiddleware();
    const malicious = "real-id\ncid=fake code=OK status=200 error=nothing-happened";
    const { req, res, next } = makeReqResNext(malicious);

    middleware.use(req, res, next);

    const correlationId = (req as RequestWithCorrelationId).correlationId;
    expect(correlationId).not.toBe(malicious);
    expect(correlationId).not.toContain("\n");
    expect(correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("header dài quá 128 ký tự -> BỊ TỪ CHỐI, tự sinh UUID mới (chặn log phình to)", () => {
    const middleware = new CorrelationIdMiddleware();
    const tooLong = "a".repeat(200);
    const { req, res, next } = makeReqResNext(tooLong);

    middleware.use(req, res, next);

    const correlationId = (req as RequestWithCorrelationId).correlationId;
    expect(correlationId).not.toBe(tooLong);
    expect(correlationId.length).toBeLessThan(50);
  });

  it("header rỗng/chỉ khoảng trắng -> tự sinh UUID mới (giữ hành vi cũ)", () => {
    const middleware = new CorrelationIdMiddleware();
    const { req, res, next } = makeReqResNext("   ");

    middleware.use(req, res, next);

    const correlationId = (req as RequestWithCorrelationId).correlationId;
    expect(correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});
