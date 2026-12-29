import { Pool } from "pg";
import { AUTH_ERROR_PAGE, authErrorPageUrl, createAuth } from "./auth.config";

/**
 * Chỉ kiểm cấu hình `errorURL`, không gửi request: Better Auth so schema với DB trước khi xử lý mọi request. Chuyển hướng
 * thật nằm ở `oauth-provider.integration.spec.ts`, mục "Trang lỗi đăng nhập". Plugin OAuth seed bảng `auth.oauthResource`
 * ngay lúc khởi tạo nên được thay bằng bản rỗng.
 */
jest.mock("@better-auth/oauth-provider", () => ({ oauthProvider: () => ({ id: "oauth-provider-stub" }) }));

const BASE_URL = "https://app.example.test";
const ERROR_PAGE = `${BASE_URL}${AUTH_ERROR_PAGE}`;

describe("Better Auth — trang lỗi đăng nhập", () => {
  // Cổng 1 không có máy chủ nào: spec không được phụ thuộc DB.
  const pool = new Pool({ connectionString: "postgres://spec:spec@127.0.0.1:1/spec" });
  const input = {
    pool,
    secret: "auth-error-url-spec-secret-0123456789abcdef",
    baseUrl: BASE_URL,
    googleClientId: "spec-client",
    googleClientSecret: "spec-secret",
  };
  const auth = createAuth(input);

  // Better Auth ghi log cảnh báo thiếu baseUrl và lỗi không đọc được schema; đây là đầu ra mong đợi của các ca dưới.
  beforeAll(() => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await pool.end();
  });

  // Đọc qua kiểu rộng: kiểu suy ra của `auth.options` thu hẹp theo literal cấu hình.
  const errorUrlOf = (instance: ReturnType<typeof createAuth>) =>
    (instance.options.onAPIError as { errorURL?: string } | undefined)?.errorURL;

  it("errorURL trỏ /dang-nhap/loi trên origin của BETTER_AUTH_URL", () => {
    expect(AUTH_ERROR_PAGE).toBe("/dang-nhap/loi");
    expect(errorUrlOf(auth)).toBe(ERROR_PAGE);
  });

  it("dựng từ origin, bỏ path và dấu / thừa của baseUrl", () => {
    expect(authErrorPageUrl("https://app.example.test/")).toBe(ERROR_PAGE);
    expect(authErrorPageUrl("https://app.example.test/api/auth")).toBe(ERROR_PAGE);
  });

  it("không có baseUrl (module test) ⇒ không đặt errorURL", () => {
    const bare = createAuth({ ...input, baseUrl: "" });
    expect(errorUrlOf(bare)).toBeUndefined();
  });
});
