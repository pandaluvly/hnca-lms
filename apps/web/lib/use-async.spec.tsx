/**
 * `useAsync` — các bất biến của lượt TẢI LẠI (`lib/use-async.ts`).
 *
 * Vì sao file này tồn tại: sửa `useAsync` để `reload()` giữ dữ liệu cũ
 * (stale-while-revalidate) là thứ mở đường cho một lỗi hỏng âm thầm — giữ dữ liệu
 * của lớp 2 trên màn trong lúc tải lớp 3. Các test dưới canh đúng ranh đó:
 * ĐỔI `key` thì phải xoá, CÙNG `key` thì phải giữ, màn LỖI cũng không được giữ.
 *
 * Bối cảnh lỗi đã trả giá: `.ai/EVIDENCE-nghiem-thu-lat-A-prod-2026-09-10.md` §2.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { useLayoutEffect, useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "./api.js";
import { useAsync } from "./use-async.js";

test.afterEach(cleanup);

/** Nguồn dữ liệu treo được: mỗi `key` trả một giá trị, chỉ khi được thả. */
function nguonTreo() {
  const cho: { key: string; res: (v: string) => void; rej: (e: unknown) => void }[] = [];
  const taiTheoKey = (key: string) =>
    new Promise<string>((res, rej) => {
      cho.push({ key, res, rej });
    });
  return {
    taiTheoKey,
    soLanGoi: () => cho.length,
    keyLanCuoi: () => cho[cho.length - 1]?.key,
    tha: async (value: string) => {
      const c = cho[cho.length - 1]!;
      await act(async () => { c.res(value); });
    },
    nem: async (err: unknown) => {
      const c = cho[cho.length - 1]!;
      await act(async () => { c.rej(err); });
    },
  };
}

/**
 * Ghi lại MỖI LẦN COMMIT, không phải mỗi lần render.
 *
 * Vì sao cần: thứ phải chứng minh là "không frame nào mang dữ liệu key cũ dưới key
 * mới được VẼ RA". Assert trên DOM sau `userEvent.click()` không đo được — `act()`
 * đã flush hết effect trước khi assert chạy, nên một frame stale đã commit rồi biến
 * mất vẫn lọt. `useLayoutEffect` không deps chạy đúng một lần mỗi commit, nên mảng
 * log này là danh sách đầy đủ những gì người dùng thực sự có thể thấy.
 *
 * Đây chính là lỗ đo reviewer độc lập bắt được ở vòng 1.
 */
function GhiLai({ log, nhan }: { log: string[]; nhan: string }) {
  useLayoutEffect(() => {
    log.push(nhan);
  });
  return null;
}

function Man({
  nguon,
  keyDau,
  log = [],
}: {
  nguon: ReturnType<typeof nguonTreo>;
  keyDau: string;
  log?: string[];
}) {
  const [key, setKey] = useState(keyDau);
  const state = useAsync(key, () => nguon.taiTheoKey(key));
  return (
    <div>
      <GhiLai log={log} nhan={`${key}|${state.status === "ready" ? state.data : state.status}`} />
      <button type="button" onClick={() => setKey("lop-3")}>
        sang lớp 3
      </button>
      <button type="button" onClick={state.reload}>
        tải lại
      </button>
      <p>trạng thái: {state.status}</p>
      {state.status === "ready" ? <p>dữ liệu: {state.data}</p> : null}
      {state.status === "error" ? <p>lỗi: {state.message}</p> : null}
    </div>
  );
}

test("reload() trên CÙNG key: giữ dữ liệu cũ trên màn trong lúc tải lại", async () => {
  const nguon = nguonTreo();
  await act(async () => {
    render(<Man nguon={nguon} keyDau="lop-2" />);
  });
  await nguon.tha("buổi của lớp 2");
  assert.ok(screen.getByText(/dữ liệu: buổi của lớp 2/));

  await userEvent.click(screen.getByRole("button", { name: "tải lại" }));

  // Lượt thứ hai đang bay. Dữ liệu cũ PHẢI còn — đây là điều kiện để state cục bộ
  // của cây con (thông báo 409/200 của `ReleaseSessionButton`) không bị unmount.
  assert.equal(nguon.soLanGoi(), 2);
  assert.ok(screen.getByText(/dữ liệu: buổi của lớp 2/));
  assert.ok(screen.getByText(/trạng thái: ready/));

  await nguon.tha("buổi của lớp 2, bản mới");
  assert.ok(screen.getByText(/dữ liệu: buổi của lớp 2, bản mới/));
});

test("ĐỔI key: KHÔNG commit frame nào mang dữ liệu lớp 2 dưới key lớp 3", async () => {
  const nguon = nguonTreo();
  const log: string[] = [];
  await act(async () => {
    render(<Man nguon={nguon} keyDau="lop-2" log={log} />);
  });
  await nguon.tha("buổi của lớp 2");
  assert.ok(screen.getByText(/dữ liệu: buổi của lớp 2/));

  await userEvent.click(screen.getByRole("button", { name: "sang lớp 3" }));

  // ⚠️ VẾ QUAN TRỌNG NHẤT của file này, và là chỗ vòng review 1 bị bác.
  //
  // Không đủ nếu chỉ assert DOM *sau* cú bấm: lúc đó effect đã flush xong. Phải
  // soi TOÀN BỘ lịch sử commit. Một frame `lop-3|buổi của lớp 2` là một frame
  // người dùng đọc được con số của lớp khác dưới tên lớp mình đang mở.
  assert.deepEqual(
    log.filter((d) => d.startsWith("lop-3|") && d.includes("buổi của lớp 2")),
    [],
    `có frame stale được commit: ${JSON.stringify(log)}`,
  );

  assert.equal(nguon.keyLanCuoi(), "lop-3");
  assert.equal(screen.queryAllByText(/buổi của lớp 2/).length, 0);
  assert.ok(screen.getByText(/trạng thái: loading/));

  await nguon.tha("buổi của lớp 3");
  assert.ok(screen.getByText(/dữ liệu: buổi của lớp 3/));
  // Và đối chứng: log PHẢI có ít nhất một frame đúng, để test không xanh chỉ vì
  // `log` rỗng hay `GhiLai` không chạy.
  assert.ok(log.includes("lop-3|buổi của lớp 3"), JSON.stringify(log));
  assert.ok(log.includes("lop-2|buổi của lớp 2"), JSON.stringify(log));
});

// ── KHE RACE VÒNG 2 — GUARD CÓ, PHÉP ĐO THÌ KHÔNG ─────────────────────────────
//
// Reviewer độc lập (vòng 2 · 2026-09-10) chỉ ra: cleanup của effect cũ là passive
// effect, React chạy SAU commit; nếu promise của lượt CŨ resolve trong khe giữa
// commit key mới và cleanup thì cờ `cancelled` vẫn `false` ⇒ ghi được dữ liệu lớp 2
// dưới key lớp 3.
//
// Bản hiện tại của `use-async.ts` bịt bằng CẤU TRÚC DỮ LIỆU: `key` gắn vào chính
// state, nên lượt lạc hậu tự vô hiệu. Kèm `keyDaCommitRef` gán TRONG EFFECT làm lớp
// phòng thứ hai — reviewer độc lập xác nhận ref đó **thừa**, giữ vì vô hại.
// (Guard `keyMoiNhatRef` ghi trong THÂN RENDER là bản cũ, đã bị bác vì trái luật
// React — không còn trong code, đừng dựng lại.)
//
// ⚠️ VẾ "LƯỢT CŨ VỀ MUỘN" VẪN CHƯA CÓ PHÉP ĐO PHÂN BIỆT ĐƯỢC. Đã thử ba cách mở khe,
// mutation "bỏ phép kiểm key, chỉ dựa vào `cancelled`" SỐNG SÓT cả ba (lúc đo bộ test
// có 127 bài và cả 127 đều xanh; nay bộ test là 126 bài vì hai test race không phân
// biệt được đã bị xoá — xem đoạn cuối):
//
//   1. `fireEvent.click` — RTL tự bọc `act`, `act` flush passive effect ⇒ cleanup
//      chạy trước khi promise cũ về.
//   2. `dispatchEvent` thô ngoài `act` — probe xác nhận cleanup BỊ HOÃN thật, nhưng
//      không chắc commit của key mới đã xong lúc thả promise, nên `setState` của
//      lượt cũ rơi vào lúc key vẫn là key cũ ⇒ hợp lệ, không phải ca cần đo.
//   3. `flushSync` — ép commit xong, nhưng `flushSync` cũng flush luôn passive
//      effect ⇒ khe đóng lại y như cách 1.
//
// Nên ở đây CỐ Ý KHÔNG có test cho ca đó: một test xanh không phân biệt được sẽ bị
// đọc thành bằng chứng, mà nó không phải. Guard vẫn giữ vì nó rẻ và đúng về lập
// luận — nhưng phải ghi rõ là **chưa đo được**, không phải **đã chứng minh**.
// Ghi nợ: `.ai/KNOWN_ISSUES.md`.

test("bấm [Thử lại] từ màn lỗi: phải về loading, không đứng im ở màn lỗi", async () => {
  const nguon = nguonTreo();
  await act(async () => {
    render(<Man nguon={nguon} keyDau="lop-2" />);
  });
  await nguon.nem(new ApiError(500, "server", "API trả 500."));
  assert.ok(screen.getByText(/lỗi: API trả 500\./));

  await userEvent.click(screen.getByRole("button", { name: "tải lại" }));

  // Nhánh `error` KHÔNG được giữ lại: người bấm phải thấy dấu hiệu là đã bấm.
  assert.ok(screen.getByText(/trạng thái: loading/));
  assert.equal(screen.queryAllByText(/lỗi: API trả 500\./).length, 0);

  await nguon.tha("buổi của lớp 2");
  assert.ok(screen.getByText(/dữ liệu: buổi của lớp 2/));
});
