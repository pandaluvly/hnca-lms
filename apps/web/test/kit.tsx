/**
 * Bộ đồ nghề dùng chung cho test React của `apps/web`.
 *
 * Mục đích: một spec mới chỉ cần `import { renderWithRouter, deferredFetch }
 * from "../test/kit.js"` rồi viết test — không dựng router, không nhớ dọn DOM,
 * không nhớ khôi phục `fetch` (xem `test/setup.ts`).
 */

import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ShellLayout } from "../components/shell/ShellLayout.js";

/** Ghi lại điều hướng mà component yêu cầu — đường dẫn, không chỉ "có gọi". */
export type RouterCalls = {
  replaced: string[];
  pushed: string[];
  refreshed: number;
};

/**
 * Render kèm router GIẢ nhưng qua `AppRouterContext` THẬT của Next.
 *
 * VÌ SAO KHÔNG mock module `next/navigation`: mock cả module thì `useRouter()`
 * thật không còn được gọi, và test sẽ xanh kể cả khi component đổi sang một API
 * điều hướng khác hẳn. Ở đây hook gọi `useRouter()` thật, ta chỉ thay cái router
 * nó nhận về.
 *
 * VÌ SAO GOM VÀO ĐÂY: `next/dist/shared/lib/...` là đường dẫn NỘI BỘ của Next,
 * không nằm trong API công khai. Nâng Next mà nó đổi chỗ thì chỉ phải sửa MỘT
 * file này, thay vì mọi spec có render.
 */
export function renderWithRouter(ui: ReactElement): RouterCalls {
  const calls: RouterCalls = { replaced: [], pushed: [], refreshed: 0 };
  const router = {
    replace: (href: string) => void calls.replaced.push(href),
    push: (href: string) => void calls.pushed.push(href),
    refresh: () => void (calls.refreshed += 1),
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  } as unknown as AppRouterInstance;

  render(<AppRouterContext.Provider value={router}>{ui}</AppRouterContext.Provider>);
  return calls;
}

/**
 * Render một trang dưới layout THẬT của shell (`app/(shell)/layout.tsx`): `me` do layout tải, trang lấy
 * nó qua context, topbar và nav do layout dựng. `pathname` cho những trang mà shell suy `cohortId` từ URL;
 * `search` (vd `"?the=tai-lieu"`) cho trang đọc `useSearchParams()` — cũng đặt vào `window.location`.
 */
export function renderInShell(ui: ReactElement, pathname?: string, search?: string): RouterCalls {
  let page = <ShellLayout>{ui}</ShellLayout>;
  if (search !== undefined) {
    window.history.replaceState(null, "", `${pathname ?? window.location.pathname}${search}`);
    page = <SearchParamsContext.Provider value={new URLSearchParams(search)}>{page}</SearchParamsContext.Provider>;
  }
  return renderWithRouter(pathname === undefined ? page : <PathnameContext.Provider value={pathname}>{page}</PathnameContext.Provider>);
}

/** Điều khiển một `fetch` bị treo — test tự chọn lúc máy chủ "trả lời". */
export type DeferredFetch = {
  /** Đường dẫn của từng lời gọi, theo thứ tự. Đếm REQUEST THẬT. */
  calls: string[];
  /** Cho lời gọi ĐANG treo kết thúc với mã trạng thái này. */
  finish: (status: number) => void;
};

/**
 * Thay `globalThis.fetch` bằng bản trả promise CHƯA giải quyết.
 *
 * Phải trì hoãn được thì mới kiểm nổi những chốt kiểu "đang chờ thì bấm nữa
 * không ăn": nếu `fetch` resolve ngay, cú bấm thứ hai rơi vào lúc trạng thái
 * `pending` đã về `false`, và bản CÓ chốt lẫn bản BỎ chốt đều gọi hai lần — test
 * sẽ xanh với cả hai, tức không canh gì.
 *
 * Không cần khôi phục `fetch`: `test/setup.ts` làm sau mỗi test.
 */
export function deferredFetch(): DeferredFetch {
  const calls: string[] = [];
  let settle!: (res: Response) => void;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Promise<Response>((resolve) => {
      settle = resolve;
    });
  }) as typeof fetch;
  return { calls, finish: (status: number) => settle(new Response(null, { status })) };
}

/** `fetch` trả lời NGAY với mã trạng thái cho trước. */
export function instantFetch(status: number): void {
  globalThis.fetch = (async () => new Response(null, { status })) as typeof fetch;
}

/**
 * `outerHTML` của một phần tử, nội dung mỗi `<svg>` rút gọn còn thẻ mở (giữ class/thuộc tính, bỏ `path`):
 * ghim được class, thuộc tính và chữ của một khối mà không chép dữ liệu hình vẽ của icon vào test.
 */
export function markupOf(el: Element): string {
  return el.outerHTML.replace(/(<svg\b[^>]*>)[\s\S]*?<\/svg>/g, "$1</svg>");
}

/**
 * Đặt `window.matchMedia` trả `matches` cho mọi truy vấn: `false` = khung nhìn hẹp (dưới `lg`), `true` = rộng.
 * Trả hàm khôi phục; mặc định jsdom không có `matchMedia` và `useTuLg` coi là rộng.
 */
export function datKhungNhin(rong: boolean): () => void {
  const goc = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: rong,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = goc;
  };
}
