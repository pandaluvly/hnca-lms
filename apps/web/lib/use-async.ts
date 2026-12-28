"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";

export type AsyncState<T> =
  | { status: "loading" }
  | {
      status: "error";
      message: string;
      unauthorized: boolean;
      /**
       * 403 — có phiên nhưng thiếu role. Tách khỏi lỗi thường vì nó KHÔNG
       * thử lại được: cùng tài khoản bấm lại vẫn 403. Màn hình phải đổi lời
       * và đưa lối thoát, không đưa nút "Thử lại".
       */
      forbidden: boolean;
    }
  | { status: "ready"; data: T };

/**
 * Hook tải dữ liệu tối thiểu — CỐ Ý không dùng thư viện state/query.
 *
 * `SPEC-web-ui §2.3`: không tự dựng tầng lưu session/cache ở client. Cache
 * trạng thái đăng nhập sẽ lệch với thực tế khi session hết hạn hoặc bị thu hồi
 * (`is_active=false`), và cái lệch đó không có gì báo.
 *
 * **`key` là chuỗi, KHÔNG phải mảng deps.** Bản đầu nhận `deps: unknown[]` rồi
 * `[...deps, nonce]` trong `useEffect` — cách đó buộc phải tắt
 * `react-hooks/exhaustive-deps`, mà tắt một rule an toàn để giữ một API tiện
 * tay là đổi sai hướng. Chuỗi `key` diễn đạt đúng ý cần: "dữ liệu này thuộc về
 * cái gì; đổi thì tải lại".
 *
 * `fnRef` giữ hàm mới nhất mà không đưa nó vào deps — người gọi thường truyền
 * arrow function tạo mới mỗi lần render, đưa vào deps là tải lại vô hạn.
 */
export function useAsync<T>(
  key: string,
  fn: () => Promise<T>,
): AsyncState<T> & { reload: () => void } {
  /**
   * State mang THEO `key` của lượt đã sinh ra nó.
   *
   * ⚠️ Đây là bản thứ ba của đoạn này; hai bản trước đều bị reviewer độc lập bác,
   * ghi lại để không ai dựng lại:
   *
   *  1. So sánh `key` trong `useEffect` → effect chạy SAU commit, nên React commit
   *     được **một frame** dữ liệu key cũ dưới tiêu đề key mới.
   *  2. So sánh trong thân render + `keyMoiNhatRef.current = key` ghi trong thân
   *     render → bịt được frame đó, nhưng **ghi ref trong render là trái luật
   *     React**: một concurrent render bị bỏ dở vẫn đổi ref, và lượt tải hợp lệ
   *     của màn đang commit bị chặn oan ⇒ màn kẹt `loading`.
   *
   * Gắn `key` vào chính state thì không cần ref nào, và không cần `setState` trong
   * thân render: lượt nào về muộn cũng **tự vô hiệu** vì `key` của nó không còn
   * khớp `key` đang render. Hỏng âm thầm mà cả hai bản trên đi bịt — hiện lịch
   * buổi lớp 2 dưới tên lớp 3 — bị bịt bằng cấu trúc dữ liệu, không bằng timing.
   */
  const [luot, setLuot] = useState<{ key: string } & AsyncState<T>>({
    key,
    status: "loading",
  });
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const fnRef = useRef(fn);
  fnRef.current = fn;

  /**
   * `key` của lượt ĐÃ COMMIT gần nhất. Gán trong effect (pha commit), KHÔNG trong
   * thân render — đó đúng là chỗ bản 2 làm sai.
   *
   * ⚠️ LÀ LỚP PHÒNG THỨ HAI, KHÔNG PHẢI ĐIỀU KIỆN CẦN. Bản trước của comment này
   * ghi "thiếu nó thì màn kẹt `loading` vĩnh viễn" — reviewer độc lập (Claude
   * opus, vòng 5) bác: SAI, ref này thực chất thừa, vì `key` gắn trong state đã
   * khiến mọi lượt lạc hậu không đọc được rồi. Giữ lại vì nó vô hại và chặn sớm
   * hơn một bước; nhưng tôi KHÔNG dựng được phép đo phân biệt cho nó (xem
   * `.ai/KNOWN_ISSUES.md`), nên đừng đọc nó như thứ đã chứng minh là cần.
   */
  const keyDaCommitRef = useRef(key);

  useEffect(() => {
    // `cancelled` chặn setState sau khi unmount — không phải để tối ưu, mà để
    // màn hình đã rời không ghi đè trạng thái của màn mới.
    let cancelled = false;
    keyDaCommitRef.current = key;

    setLuot((truoc) => {
      // `reload()` trên CÙNG `key` ⇒ giữ dữ liệu cũ trong lúc tải lại
      // (stale-while-revalidate), để màn không nháy trắng mỗi lần tải lại.
      //
      // ⚠️ ĐÂY KHÔNG PHẢI BẢN SỬA CỦA S-06 — đừng đọc lẫn. Bản sửa S-06 nằm ở
      // `StaffSessionsScreen` (màn hình sở hữu câu thông báo), vì thẻ buổi bị gỡ
      // khi `is_released` thành true nên không state nào trong nút sống nổi. Chi
      // tiết: `.ai/EVIDENCE-nghiem-thu-lat-A-prod-2026-09-10.md` §2.
      //
      // Nhánh `error` KHÔNG được giữ: `ErrorState onRetry={reload}` phải đưa
      // người dùng về `loading` thật, nếu không bấm [Thử lại] sẽ không có dấu
      // hiệu nào là đã bấm.
      if (truoc.key === key && truoc.status === "ready") return truoc;
      return { key, status: "loading" };
    });

    const keyCuaLuotNay = key;
    /** Lượt đã bị một lượt khác vượt qua — cấm ghi, kể cả khi cleanup chưa chạy. */
    const daLacHau = () => cancelled || keyDaCommitRef.current !== keyCuaLuotNay;

    void fnRef
      .current()
      .then((data) => {
        if (!daLacHau()) setLuot({ key: keyCuaLuotNay, status: "ready", data });
      })
      .catch((err: unknown) => {
        // Lỗi của lượt CŨ cũng không được hiện dưới key mới: nó sẽ thành màn lỗi
        // của một lớp mà người dùng không còn mở.
        if (daLacHau()) return;
        setLuot({
          key: keyCuaLuotNay,
          status: "error",
          message: err instanceof Error ? err.message : String(err),
          unauthorized: err instanceof ApiError && err.kind === "unauthorized",
          forbidden: err instanceof ApiError && err.kind === "forbidden",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [key, nonce]);

  // Lượt thuộc `key` khác thì coi như chưa có gì — không cần xoá state, chỉ không
  // đọc nó. Nhờ vậy không có frame nào commit dữ liệu của key cũ.
  const state: AsyncState<T> = luot.key === key ? luot : { status: "loading" };

  return { ...state, reload };
}
