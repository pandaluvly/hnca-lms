import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `audit-ip-cloudflare.integration.spec.ts` dựng app qua `configureHttpApp` nhưng không chạy `main.ts`
 * (nó tự listen khi import). Test này khoá phần còn lại của dây nối: `main.ts` gọi `configureHttpApp(app)`
 * đúng một lần và trước `app.listen`.
 */
describe("main.ts dùng configureHttpApp", () => {
  const main = readFileSync(join(__dirname, "main.ts"), "utf8");

  it("gọi configureHttpApp(app) đúng một lần, trước app.listen", () => {
    const calls = main.match(/configureHttpApp\(app\);/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(main.indexOf("configureHttpApp(app);")).toBeLessThan(main.indexOf("await app.listen("));
  });

  it("không tự đặt trust proxy riêng ngoài configureHttpApp", () => {
    expect(main).not.toMatch(/["']trust proxy["']/);
  });
});
