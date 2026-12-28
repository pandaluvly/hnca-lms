import { Pool } from "pg";
import { AUTH_ERROR_PAGE, authErrorPageUrl, createAuth } from "./auth.config";

/**
 * Plugin OAuth seed bảng `auth.oauthResource` ngay lúc khởi tạo nên cần DB. Spec này chỉ kiểm phần
 * trang lỗi, thay plugin bằng bản rỗng để chạy không DB; hành vi với plugin thật nằm ở
 * `oauth-provider.integration.spec.ts`, mục "Trang lỗi đăng nhập".
 */
jest.mock("@better-auth/oauth-provider", () => ({ oauthProvider: () => ({ id: "oauth-provider-stub" }) }));

const BASE_URL = "https://app.example.test";
const ERROR_PAGE = `${BASE_URL}${AUTH_ERROR_PAGE}`;

describe("Better Auth — trang lỗi đăng nhập", () => {
  // Pool không bao giờ mở kết nối: các đường dưới đây dừng trước mọi truy vấn.
  const pool = new Pool({ connectionString: "postgres://spec:spec@127.0.0.1:1/spec" });
  const input = {
    pool,
    secret: "auth-error-url-spec-secret-0123456789abcdef",
    baseUrl: BASE_URL,
    googleClientId: "spec-client",
    googleClientSecret: "spec-secret",
  };
  const auth = createAuth(input);

  // Better Auth ghi log cho cảnh báo thiếu baseUrl và lỗi state; đây là đầu ra mong đợi của các ca dưới.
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

  async function redirectOf(path: string): Promise<URL> {
    const res = await auth.handler(new Request(`${BASE_URL}${path}`));
    expect(res.status).toBe(302);
    return new URL(res.headers.get("location") ?? "", BASE_URL);
  }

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

  it("/api/auth/error chuyển sang trang lỗi web, giữ mã trong ?error=", async () => {
    const target = await redirectOf("/api/auth/error?error=state_mismatch");
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE);
    expect(target.searchParams.get("error")).toBe("state_mismatch");
  });

  it("callback Google thiếu state ⇒ thẳng tới trang lỗi web với state_not_found", async () => {
    const target = await redirectOf("/api/auth/callback/google?code=x");
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE);
    expect(target.searchParams.get("error")).toBe("state_not_found");
  });

  it("đích trang lỗi không lấy từ request", async () => {
    const evil = encodeURIComponent("https://evil.test/x");
    const target = await redirectOf(`/api/auth/error?error=state_mismatch&errorURL=${evil}&errorCallbackURL=${evil}`);
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE);
  });
});
