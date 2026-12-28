/**
 * `SessionVideoChaptersForm` (T12): staff thêm chương bằng mốc phút:giây, ẩn/hiện chương; lỗi trùng mốc nói đúng lý do.
 * Chỉ assert số/chuỗi — không so DOM node với `null`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api";
import type { StaffVideoChapter } from "@/lib/schemas";
import { renderWithRouter } from "../../test/kit.js";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { SessionVideoChaptersForm } from "./SessionVideoChaptersForm.js";

function chuong(over: Partial<StaffVideoChapter>): StaffVideoChapter {
  return { id: "1", start_sec: 1440, title: "Vào bài", source: "staff", visible: true, ...over };
}

async function mount(props: Parameters<typeof SessionVideoChaptersForm>[0]) {
  await act(async () => {
    renderWithRouter(<SessionVideoChaptersForm {...props} />);
  });
}

test("thêm chương: mốc 24:00 gửi 1440 giây, tên đã bỏ khoảng trắng, rồi tải lại danh sách", async () => {
  let ds: StaffVideoChapter[] = [];
  const goi: Array<[number, number, string]> = [];
  try {
    await mount({
      sessionId: 23,
      fetchChapters: async () => ds,
      createChapter: async (id, giay, ten) => {
        goi.push([id, giay, ten]);
        ds = [chuong({ start_sec: giay, title: ten })];
        return ds[0]!;
      },
    });
    await waitFor(() => assert.ok(screen.getByText("Chưa có chương nào.")));
    await act(async () => {
      await userEvent.type(screen.getByLabelText("Mốc của chương"), "24:00");
      await userEvent.clear(screen.getByLabelText("Tên chương"));
      await userEvent.type(screen.getByLabelText("Tên chương"), "  Vào bài ");
      await userEvent.click(screen.getByRole("button", { name: "Thêm chương" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Đã thêm chương 24:00.")));
    assert.deepEqual(goi, [[23, 1440, "Vào bài"]]);
    await waitFor(() => assert.equal(screen.queryAllByText("Vào bài").length, 1));
  } finally {
    cleanup();
  }
});

test("mốc sai dạng ⇒ báo cách gõ, không gọi API", async () => {
  let goi = 0;
  try {
    await mount({ sessionId: 23, fetchChapters: async () => [], createChapter: async () => { goi += 1; return chuong({}); } });
    await act(async () => {
      await userEvent.type(screen.getByLabelText("Mốc của chương"), "24");
      await userEvent.click(screen.getByRole("button", { name: "Thêm chương" }));
    });
    await waitFor(() => assert.ok(screen.getByText(/Mốc phải có dạng phút:giây/)));
    assert.equal(goi, 0);
  } finally {
    cleanup();
  }
});

test("409 CHAPTER_START_TAKEN ⇒ câu trùng mốc, không phải lỗi hệ thống", async () => {
  try {
    await mount({
      sessionId: 23,
      fetchChapters: async () => [],
      createChapter: async () => {
        throw new ApiError(409, "server", "trùng", "CHAPTER_START_TAKEN");
      },
    });
    await act(async () => {
      await userEvent.type(screen.getByLabelText("Mốc của chương"), "24:00");
      await userEvent.click(screen.getByRole("button", { name: "Thêm chương" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Buổi này đã có chương ở đúng mốc đó.")));
    assert.equal(screen.queryAllByText(/Lỗi từ hệ thống/).length, 0);
  } finally {
    cleanup();
  }
});

test("Ẩn gửi visible:false; chương đang ẩn có nút Hiện lại gửi visible:true", async () => {
  let ds = [chuong({ id: "5" }), chuong({ id: "6", start_sec: 60, title: "Chào hỏi", visible: false })];
  const goi: Array<[string, boolean]> = [];
  try {
    await mount({
      sessionId: 23,
      fetchChapters: async () => ds,
      updateChapter: async (_id, chapterId, patch) => {
        goi.push([chapterId, patch.visible]);
        ds = ds.map((c) => (c.id === chapterId ? { ...c, visible: patch.visible } : c));
        return ds.find((c) => c.id === chapterId)!;
      },
    });
    await waitFor(() => assert.ok(screen.getByText("(đang ẩn)")));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Ẩn" }));
    });
    await waitFor(() => assert.equal(screen.queryAllByText("(đang ẩn)").length, 2));
    await act(async () => {
      await userEvent.click(screen.getAllByRole("button", { name: "Hiện lại" })[0]!);
    });
    assert.deepEqual(goi, [["5", false], ["5", true]]);
  } finally {
    cleanup();
  }
});

test("chưa nhập mốc ⇒ nút Thêm chương tắt có câu lý do, bấm không gọi API; nhập mốc ⇒ bật", async () => {
  let goi = 0;
  try {
    await mount({ sessionId: 23, fetchChapters: async () => [], createChapter: async () => { goi += 1; return chuong({}); } });
    await waitFor(() => assert.ok(screen.getByText("Chưa có chương nào.")));
    const nut = screen.getByRole("button", { name: "Thêm chương" });
    tatCoLyDo(nut, "Nhập mốc thời gian để thêm chương.");
    await act(async () => {
      await userEvent.click(nut);
    });
    assert.equal(goi, 0);
    await act(async () => {
      await userEvent.type(screen.getByLabelText("Mốc của chương"), "24:00");
    });
    dangBat(nut);
    assert.ok(screen.queryByText("Nhập mốc thời gian để thêm chương.") === null, "đã có mốc ⇒ không còn câu lý do");
  } finally {
    cleanup();
  }
});
