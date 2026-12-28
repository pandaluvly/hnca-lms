// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          // `const { DATABASE_URL, ...rest } = ENV` là cách LOẠI một khoá, và
          // khoá bị loại buộc phải mang ĐÚNG tên thật của biến môi trường —
          // không đổi thành `_DATABASE_URL` được mà không đổi luôn ý nghĩa.
          // Đây chính là ca `ignoreRestSiblings` sinh ra để phục vụ; bật nó là
          // khai đúng ý đồ, không phải nới luật cho qua chuyện (2026-09-07,
          // khi bật lint cho `apps/worker`).
          ignoreRestSiblings: true,
        },
      ],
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
    // Trang tĩnh chạy trong trình duyệt (`apps/web/public/zoom/*.js`), không qua bundler: khai tường minh các global
    // trình duyệt nó dùng thay vì mở cả môi trường; dùng thêm API nào thì đỏ ở đây.
    files: ["apps/web/public/zoom/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        globalThis: "readonly",
        URLSearchParams: "readonly",
      },
    },
  },
  {
    // Giao diện web: luật hook (deps thiếu, hook gọi có điều kiện) và a11y của JSX (nhãn, alt, vai trò,
    // bàn phím) — nhóm lỗi mà `tsc` không thấy. Chỉ bật hai rule của react-hooks, không kéo cả bộ
    // `recommended` (bản 7 mang theo các rule của React Compiler, ngoài phạm vi).
    files: ["apps/web/**/*.tsx"],
    languageOptions: jsxA11y.flatConfigs.recommended.languageOptions,
    plugins: { ...jsxA11y.flatConfigs.recommended.plugins, "react-hooks": reactHooks },
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      // Thư mục nháp của phiên điều phối (brief, script tạm) — đã nằm trong .gitignore, không phải code sản phẩm.
      ".dely-dispatch/**",
      // ---------------------------------------------------------------------
      // TẠM THỜI — ba app dưới đây KHÔNG được lint. Gate này báo "sạch" về
      // code nó KHÔNG ĐỌC, đừng đọc nhầm thành "toàn repo đã lint".
      //
      // Lý do (I-6, review Phase 3A Task 1): ba app có sẵn nhiều vi phạm rule
      // từ trước; bật lint cho chúng là một task DỌN riêng, không phải việc
      // của Task 1b (Task 1b chỉ dựng cổng cho `packages/**` — 1 863 dòng
      // gateway mới trước đó không có cổng tự động nào).
      //
      // ✅ ĐÃ GỠ 2026-09-07 — ba app nay ĐƯỢC lint. Giữ lại khối chú thích này
      // vì nó ghi một phép đo sai suýt định giá nhầm cả task: `apps/bot` báo
      // 94 vi phạm, nghe như "nhiều vi phạm có sẵn" đúng như dòng trên nói.
      // Đo kỹ thì 80/94 là `no-undef` cho `process`/`console`/`fetch` trong
      // `apps/bot/.verify-tmp/*.js` — thư mục RÁC BUILD, không phải source
      // (`.gitignore:26` đã loại nó khỏi git, nhưng ignore của ESLint lúc đó
      // là `.verify-tmp*/**`, chỉ khớp ở GỐC repo, không khớp
      // `apps/bot/.verify-tmp/`). Vi phạm THẬT của cả ba app cộng lại là ~30.
      // → Bài học giữ lại: một con số lớn trong báo cáo lint có thể là lỗi
      //   PHẠM VI ĐO, không phải nợ kỹ thuật. Sửa pattern rẻ hơn sửa 80 chỗ.
      // ---------------------------------------------------------------------
      // `scripts/**` — công cụ VẬN HÀNH, không phải code ứng dụng, không vào
      // build và không được import từ đâu. `e2e-7-lenh-console.js` chạy trong
      // DevTools Console của trình duyệt (`window`, `console`, `fetch` là môi
      // trường ở đó), nên bộ globals của config này báo `no-undef` cho đúng
      // những thứ vốn phải có mặt. Lint nó bằng luật của code Node/Nest là đo
      // sai đối tượng. Cổng đúng cho nhóm này là `node --check` / `bash -n`,
      // đã chạy khi soạn (2026-09-06).
      "scripts/**",
      ".data/**",
      // `**/` ở đầu là BẮT BUỘC: `.verify-tmp*/**` chỉ khớp ở gốc repo, nên
      // `apps/bot/.verify-tmp/` vẫn bị lint suốt (80 lỗi ma, xem khối trên).
      "**/.verify-tmp*/**",
      ".git/**",
      ".gitnexus/**",
      "db/**",
      // Rác build của Next (`apps/web/.next/`). Cùng loại bẫy với
      // `.verify-tmp` ở khối trên, và cùng cách đo sai: lần đầu bật lint cho
      // `apps/web` báo 4 642 lỗi — nghe như app mới viết đã nợ ngập đầu. Đo kỹ
      // thì 73/74 file lỗi nằm trong `.next/` (đã `.gitignore`), vi phạm THẬT
      // của source đúng **một**. Thêm pattern rẻ hơn sửa 4 641 chỗ không tồn tại.
      "**/.next/**",
      // Bản SDK Zoom chép vào `public/zoom/sdk/` lúc build (đã `.gitignore`): file minify của bên thứ ba.
      "apps/web/public/zoom/sdk/**",
    ],
  },
);
