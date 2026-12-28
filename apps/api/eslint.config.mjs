// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      sourceType: "commonjs",
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // no-floating-promises cần type info (typed linting) — bỏ qua ở đây,
      // `pnpm typecheck` (tsc --noEmit) là nơi bắt lỗi type thật.
    },
  },
  {
    // -----------------------------------------------------------------------
    // File `.mjs` chạy bằng `node` THẬT (probe, script kiểm tra), không đi qua
    // bundle Nest. Không khai globals Node ở đây thì `console`/`process` bị
    // báo `no-undef` — đúng 26 lỗi mà `npx eslint .` đỏ liên tục từ commit
    // `9ec7519` tới 2026-09-07. Đó là lỗi CỦA CẤU HÌNH, không phải của code:
    // `apps/api/test/auth-cookie-prefix.probe.mjs` gọi `process.exit()` để báo
    // hỏng cho CI, tức `process` là thứ BẮT BUỘC phải có, không phải sơ suất.
    //
    // Khai TƯỜNG MINH từng global thay vì kéo package `globals`: danh sách
    // ngắn, đọc là biết probe được phép chạm vào đâu, và thêm một API Node mới
    // sẽ đỏ ở đây — buộc người thêm phải khai, thay vì mở toang cả môi trường.
    // -----------------------------------------------------------------------
    files: ["**/*.mjs"],
    languageOptions: {
      sourceType: "module",
      globals: {
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        fetch: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
      },
    },
  },
  {
    ignores: ["dist/", "node_modules/", "eslint.config.mjs"],
  },
);
