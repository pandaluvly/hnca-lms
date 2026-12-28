import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { ZaloUnlinkTokenService } from "./zalo-unlink-token";

function buildService(secret = "a".repeat(32)): ZaloUnlinkTokenService {
  const configService = {
    get: jest.fn(() => secret),
  } as unknown as ConfigService<EnvConfig, true>;
  return new ZaloUnlinkTokenService(configService);
}

describe("ZaloUnlinkTokenService", () => {
  it("sign rồi verify trả đúng linkId trong hạn", () => {
    const service = buildService();
    const now = new Date("2026-09-22T00:00:00Z");
    const token = service.sign(42n, now);

    const result = service.verify(token, new Date("2026-09-25T00:00:00Z"));

    expect(result).toEqual({ linkId: 42n });
  });

  it("hết hạn (đúng 7 ngày + 1ms) ⇒ null", () => {
    const service = buildService();
    const now = new Date("2026-09-22T00:00:00Z");
    const token = service.sign(1n, now);

    const result = service.verify(token, new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000 + 1));

    expect(result).toBeNull();
  });

  it("đúng biên 7 ngày tròn ⇒ vẫn hợp lệ", () => {
    const service = buildService();
    const now = new Date("2026-09-22T00:00:00Z");
    const token = service.sign(1n, now);

    const result = service.verify(token, new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000));

    expect(result).toEqual({ linkId: 1n });
  });

  it("chữ ký sai (secret khác) ⇒ null, KHÔNG khác phản hồi với hết hạn/định dạng lạ", () => {
    const signer = buildService("a".repeat(32));
    const verifier = buildService("b".repeat(32));
    const token = signer.sign(1n);

    expect(verifier.verify(token)).toBeNull();
  });

  it("payload bị sửa tay (linkId đổi, chữ ký giữ nguyên) ⇒ null", () => {
    const service = buildService();
    const token = service.sign(1n);
    const [payloadB64, sig] = token.split(".");
    const tamperedPayload = Buffer.from("999.9999999999999", "utf8").toString("base64url");

    expect(service.verify(`${tamperedPayload}.${sig}`)).toBeNull();
    expect(payloadB64).not.toEqual(tamperedPayload);
  });

  it("định dạng lạ (thiếu dấu chấm, base64 rác, chuỗi rỗng) ⇒ null, không ném lỗi", () => {
    const service = buildService();
    expect(service.verify("khong-co-dau-cham")).toBeNull();
    expect(service.verify("")).toBeNull();
    expect(service.verify("a.b.c")).toBeNull();
    expect(service.verify("!!!not-base64!!!.!!!not-base64!!!")).toBeNull();
  });

  it("hai lần sign cùng linkId cùng thời điểm ra token khác token cũ sau khi ghép lại link mới (id khác)", () => {
    const service = buildService();
    const now = new Date("2026-09-22T00:00:00Z");
    const tokenOldLink = service.sign(1n, now);
    const tokenNewLink = service.sign(2n, now);

    expect(tokenOldLink).not.toEqual(tokenNewLink);
    expect(service.verify(tokenOldLink, now)).toEqual({ linkId: 1n });
    expect(service.verify(tokenNewLink, now)).toEqual({ linkId: 2n });
  });
});
