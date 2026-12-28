import { RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { canHost } from "./zoom-host.service";
import { ZoomJoinController } from "./zoom-join.controller";
import { registrantTokenFromJoinUrl, splitRegistrantName } from "./zoom-join.service";
import { signMeetingSdkJwt } from "./zoom-sdk-signature";
import { staffCustomerKey } from "./zoom-staff-key";

const HEADERS_METADATA = "__headers__";
const HTTP_CODE_METADATA = "__httpCode__";
const handlers = ZoomJoinController.prototype as unknown as Record<string, () => unknown>;

describe("route vào phòng Zoom bằng trang web", () => {
  it("controller đi qua AuthGuard rồi RbacGuard, không có route công khai", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ZoomJoinController)).toEqual([AuthGuard, RbacGuard]);
  });

  it.each([
    ["learnerJoinToken", RequestMethod.POST, "me/cohort-sessions/:id/join-token", ["student"]],
    ["staffJoinToken", RequestMethod.POST, "cohort-sessions/:id/staff-join-token", ["trainer", "mentor", "academic_admin", "super_admin"]],
    ["cohostCandidates", RequestMethod.GET, "cohort-sessions/:id/cohost-candidates", ["trainer", "mentor", "academic_admin", "super_admin"]],
  ] as const)("%s: đúng method, path, role, Cache-Control no-store", (handler, method, path, roles) => {
    expect(Reflect.getMetadata(METHOD_METADATA, handlers[handler]!)).toBe(method);
    expect(Reflect.getMetadata(PATH_METADATA, handlers[handler]!)).toBe(path);
    expect(Reflect.getMetadata(ROLES_KEY, handlers[handler]!)).toEqual(roles);
    expect(Reflect.getMetadata(HEADERS_METADATA, handlers[handler]!)).toEqual([{ name: "Cache-Control", value: "no-store" }]);
  });

  it("hai route cấp token là POST trả 200 (không phải GET để bot xem trước link không gọi được)", () => {
    for (const handler of ["learnerJoinToken", "staffJoinToken"]) {
      expect(Reflect.getMetadata(METHOD_METADATA, handlers[handler]!)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlers[handler]!)).toBe(200);
    }
  });
});

describe("registrantTokenFromJoinUrl", () => {
  it("lấy tk từ link https của Zoom", () => {
    expect(registrantTokenFromJoinUrl("https://us02web.zoom.us/w/81234567890?tk=abc.DEF-1&pwd=x")).toBe("abc.DEF-1");
    expect(registrantTokenFromJoinUrl("https://zoom.us/w/1?tk=t")).toBe("t");
    expect(registrantTokenFromJoinUrl("https://company.zoom.com/w/1?tk=t")).toBe("t");
  });

  it.each([
    [null],
    [""],
    ["không phải url"],
    ["https://us02web.zoom.us/w/1?pwd=x"],
    ["https://us02web.zoom.us/w/1?tk="],
    ["http://us02web.zoom.us/w/1?tk=t"],
    ["https://zoom.us.evil.example/w/1?tk=t"],
    ["https://evilzoom.us/w/1?tk=t"],
    ["https://evil.example/?tk=t"],
  ])("từ chối %s", (value) => {
    expect(registrantTokenFromJoinUrl(value)).toBeNull();
  });

  it("từ chối tk dài bất thường", () => {
    expect(registrantTokenFromJoinUrl(`https://zoom.us/w/1?tk=${"a".repeat(5000)}`)).toBeNull();
  });
});

describe("splitRegistrantName", () => {
  it("từ cuối là last_name, phần còn lại là first_name; tên một từ dùng cho cả hai; rỗng dùng tên dự phòng", () => {
    expect(splitRegistrantName("Nguyễn Văn Trợ Giảng")).toEqual({ firstName: "Nguyễn Văn Trợ", lastName: "Giảng" });
    expect(splitRegistrantName("Kỹ")).toEqual({ firstName: "Kỹ", lastName: "Kỹ" });
    expect(splitRegistrantName("   ")).toEqual({ firstName: "Nhân sự", lastName: "Nhân sự" });
    expect(splitRegistrantName("a".repeat(100)).lastName).toHaveLength(64);
  });
});

describe("staffCustomerKey", () => {
  it("ổn định, đủ ngắn cho customerKey (≤ 36), khác nhau giữa buổi, người và secret", () => {
    const base = staffCustomerKey("secret", 10n, 20n);
    expect(base).toBe(staffCustomerKey("secret", 10n, 20n));
    expect(base).toMatch(/^hn[A-Za-z0-9_-]{30}$/);
    expect(base.length).toBeLessThanOrEqual(36);
    expect(new Set([base, staffCustomerKey("secret", 11n, 20n), staffCustomerKey("secret", 10n, 21n), staffCustomerKey("secret-2", 10n, 20n)]).size).toBe(4);
    // Không để lẫn (10, 21) với (102, 1): ranh giới giữa hai số phải phân biệt được.
    expect(staffCustomerKey("secret", 10n, 21n)).not.toBe(staffCustomerKey("secret", 102n, 1n));
  });
});

describe("canHost", () => {
  it("chỉ giảng viên chính hoặc admin làm host", () => {
    expect(canHost(false, "lead")).toBe(true);
    expect(canHost(true, null)).toBe(true);
    expect(canHost(false, "assistant")).toBe(false);
    expect(canHost(false, "technician")).toBe(false);
    expect(canHost(false, null)).toBe(false);
  });
});

describe("signMeetingSdkJwt ttlSeconds", () => {
  it("hạn tuỳ chỉnh tính từ iat; không truyền thì 2 giờ", () => {
    const base = { sdkKey: "k", sdkSecret: "s", meetingNumber: "1", role: 0 as const, nowMs: Date.UTC(2026, 9, 30) };
    const claims = (signature: string) => JSON.parse(Buffer.from(signature.split(".")[1]!, "base64url").toString()) as { iat: number; exp: number };
    const short = claims(signMeetingSdkJwt({ ...base, ttlSeconds: 2400 }).signature);
    expect(short.exp - short.iat).toBe(2400);
    const long = claims(signMeetingSdkJwt(base).signature);
    expect(long.exp - long.iat).toBe(7200);
  });
});
