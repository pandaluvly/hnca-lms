/**
 * Đường quay lại sau đăng nhập (`?next=` của `/dang-nhap`): chỉ nhận đường dẫn TƯƠNG ĐỐI cùng origin.
 * Mọi dạng trình duyệt có thể hiểu thành host khác (`//`, `\`, ký tự điều khiển bị trình duyệt bỏ
 * đi, URL tuyệt đối, scheme) đều bị từ chối.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loginHref, safeReturnPath } from "./return-path.js";

test("safeReturnPath: nhận đường dẫn tương đối cùng origin, giữ query và hash", () => {
  assert.equal(safeReturnPath("/lop-cua-toi/9"), "/lop-cua-toi/9");
  assert.equal(safeReturnPath("/lop-cua-toi/9/bai-tap/3?tab=a&b=1"), "/lop-cua-toi/9/bai-tap/3?tab=a&b=1");
  assert.equal(safeReturnPath("/check-in/9?t=xyz789"), "/check-in/9?t=xyz789");
  assert.equal(safeReturnPath("/giang-vien/4571#buoi-4267"), "/giang-vien/4571#buoi-4267");
});

test("safeReturnPath: từ chối mọi dạng trỏ ra ngoài origin", () => {
  const bad = [
    null,
    undefined,
    "",
    "lop-cua-toi/9",
    "//evil.com",
    "//evil.com/lop-cua-toi",
    "///evil.com",
    "https://evil.com",
    "https://evil.com/lop-cua-toi/9",
    "http:/evil.com",
    "javascript:alert(1)",
    "\\\\evil.com",
    "/\\evil.com",
    "/\\/evil.com",
    "/lop-cua-toi\\..\\..\\evil",
    "/\t/evil.com",
    "/\n/evil.com",
    "/\r/evil.com",
    "/\u0000/evil.com",
    " /lop-cua-toi/9",
  ];
  for (const raw of bad) assert.equal(safeReturnPath(raw), null, JSON.stringify(raw));
});

test("safeReturnPath: không quay lại chính trang đăng nhập hay trang gốc", () => {
  assert.equal(safeReturnPath("/"), null);
  assert.equal(safeReturnPath("/dang-nhap"), null);
  assert.equal(safeReturnPath("/dang-nhap?next=%2Flop-cua-toi"), null);
});

test("loginHref: kèm next khi hợp lệ, bỏ next khi không", () => {
  assert.equal(loginHref("/lop-cua-toi/9"), "/dang-nhap?next=%2Flop-cua-toi%2F9");
  assert.equal(loginHref("/lop-cua-toi/9?x=1"), "/dang-nhap?next=%2Flop-cua-toi%2F9%3Fx%3D1");
  assert.equal(loginHref("//evil.com"), "/dang-nhap");
  assert.equal(loginHref("/"), "/dang-nhap");
});

/** Kết quả an toàn = `null`, hoặc một pathname cùng origin không bao giờ bắt đầu bằng `//` hay chứa `\`. */
function assertSameOriginOrNull(raw: string, result: string | null) {
  if (result === null) return;
  assert.ok(result.startsWith("/"), `${JSON.stringify(raw)} ⇒ ${result}`);
  assert.ok(!result.startsWith("//"), `${JSON.stringify(raw)} ⇒ ${result}`);
  assert.ok(!result.includes("\\"), `${JSON.stringify(raw)} ⇒ ${result}`);
  assert.equal(new URL(result, "https://hnca.test").origin, "https://hnca.test", `${JSON.stringify(raw)} ⇒ ${result}`);
}

test("safeReturnPath: dạng mã hoá %2F%2F, %5C, mã hoá kép %252F%252F ⇒ null hoặc pathname cùng origin", () => {
  const encoded = [
    "%2F%2Fevil.com",
    "/%2F%2Fevil.com",
    "/%2F/evil.com",
    "%5Cevil.com",
    "/%5Cevil.com",
    "/%5C%5Cevil.com",
    "%252F%252Fevil.com",
    "/%252F%252Fevil.com",
    "/%255Cevil.com",
  ];
  for (const raw of encoded) assertSameOriginOrNull(raw, safeReturnPath(raw));
  // Không bắt đầu bằng `/` ⇒ không phải đường dẫn tương đối.
  assert.equal(safeReturnPath("%2F%2Fevil.com"), null);
  assert.equal(safeReturnPath("%5Cevil.com"), null);
  assert.equal(safeReturnPath("%252F%252Fevil.com"), null);
});

test("safeReturnPath: đọc qua URLSearchParams như /dang-nhap — next=%252F%252Fevil.com không thành //", () => {
  for (const query of ["next=%252F%252Fevil.com", "next=%2F%2Fevil.com", "next=/%5Cevil.com", "next=%2F%255Cevil.com"]) {
    const raw = new URLSearchParams(query).get("next");
    const result = safeReturnPath(raw);
    assertSameOriginOrNull(query, result);
    assert.ok(!(result ?? "/").startsWith("//"), query);
  }
});
