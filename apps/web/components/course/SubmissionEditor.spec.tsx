/**
 * `SubmissionEditor` (DR `.ai/DR-web-hoc-vien-v1.md` §9 D26, Plan H task H3) — ô soạn thảo kiểu Word
 * độc lập với `AssignmentSection` (không cần stub mạng — component này không tự gọi API).
 *
 * Acceptance rows khoá ở đây:
 *  - "Editor xuất Markdown, không HTML" — `onChangeMarkdown` không bao giờ nhận HTML (khoá bằng
 *    kiểu tham số VÀ bằng kiểm `includes("<")` sau một chuỗi thao tác đậm+danh sách).
 *  - Thanh công cụ D26: Đậm/Nghiêng/hai loại danh sách, `aria-pressed` đọc được, bấm rồi gõ ra đúng
 *    cú pháp Markdown.
 *  - Enter = đoạn mới, Shift+Enter = xuống dòng (D26).
 *  - `disabled` khoá ô soạn (form nộp bài khoá khi hết lượt/đang gửi/đang chờ chấm).
 *
 * `patchProseMirrorRangeRects()` (`./tiptap-test-polyfill.js`) BẮT BUỘC gọi trước khi render — xem
 * docstring ở đó.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { patchProseMirrorRangeRects } from "./tiptap-test-polyfill.js";
import { SubmissionEditor } from "./SubmissionEditor.js";

patchProseMirrorRangeRects();

function editorBox(): HTMLElement {
  return screen.getByLabelText("Nội dung bài làm");
}

async function dungLen(props: { initialMarkdown?: string; disabled?: boolean; onChangeMarkdown?: (md: string) => void }) {
  await act(async () => {
    render(
      <SubmissionEditor
        initialMarkdown={props.initialMarkdown ?? ""}
        disabled={props.disabled ?? false}
        onChangeMarkdown={props.onChangeMarkdown ?? (() => {})}
      />,
    );
  });
  // `next/dynamic`-style tách gói không áp cho chính component này (đó là việc của
  // `AssignmentSection.tsx`) — nhưng bản thân TipTap vẫn dựng qua vài vòng microtask nội bộ
  // (`immediatelyRender: true` giúp render ĐỒNG BỘ, nhưng cứ nhường event loop một nhịp cho chắc,
  // cùng khuôn `flushAsync` của `SessionCheckin.spec.tsx`).
  await new Promise((r) => setTimeout(r, 0));
}

test("nạp `initialMarkdown` sẵn có ⇒ hiện đúng chữ ngay khi dựng", async () => {
  try {
    await dungLen({ initialMarkdown: "Xin **chào** bạn" });
    assert.match(editorBox().textContent ?? "", /Xin chào bạn/);
  } finally {
    cleanup();
  }
});

test("bấm Đậm rồi gõ ⇒ markdown báo lên chứa `**…**`, nút Đậm chuyển `aria-pressed=true`", async () => {
  const seen: string[] = [];
  try {
    await dungLen({ onChangeMarkdown: (md) => seen.push(md) });
    const nutDam = screen.getByRole("button", { name: "Đậm" });
    assert.equal(nutDam.getAttribute("aria-pressed"), "false");
    await act(async () => {
      await userEvent.click(nutDam);
    });
    assert.equal(nutDam.getAttribute("aria-pressed"), "true", "bấm Đậm phải bật trạng thái ngay, kể cả trước khi gõ");
    await act(async () => {
      await userEvent.type(editorBox(), "chữ đậm");
    });
    const cuoi = seen.at(-1) ?? "";
    assert.ok(cuoi.includes("**chữ đậm**"), `thiếu **…** trong: ${JSON.stringify(cuoi)}`);
    // Mutation: gửi HTML — không được sinh bất kỳ dấu `<` nào trong markdown báo lên.
    assert.equal(seen.some((md) => md.includes("<")), false);
  } finally {
    cleanup();
  }
});

test("bấm Danh sách chấm rồi gõ ⇒ markdown có `- `", async () => {
  const seen: string[] = [];
  try {
    await dungLen({ onChangeMarkdown: (md) => seen.push(md) });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Danh sách chấm" }));
    });
    await act(async () => {
      await userEvent.type(editorBox(), "việc một");
    });
    assert.match(seen.at(-1) ?? "", /^- việc một$/m);
  } finally {
    cleanup();
  }
});

test("bấm Danh sách số rồi gõ ⇒ markdown có `1. `", async () => {
  const seen: string[] = [];
  try {
    await dungLen({ onChangeMarkdown: (md) => seen.push(md) });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Danh sách số" }));
    });
    await act(async () => {
      await userEvent.type(editorBox(), "bước một");
    });
    assert.match(seen.at(-1) ?? "", /^1\. bước một$/m);
  } finally {
    cleanup();
  }
});

/** `Mod` của StarterKit là Cmd trên macOS và Ctrl ở nơi khác — `prosemirror-keymap` chốt nhánh này
 * lúc nạp module, đọc đúng `navigator.platform` dưới đây. Máy dev là Mac, CI chạy Linux, nên phím
 * bổ trợ phải suy ra từ chính nền tảng đang chạy thay vì ghim cứng Cmd. */
const MOD_LA_CMD = /Mac|iP(hone|[oa]d)/.test(navigator.platform);

/** Dispatch PHÍM THẬT vào chính ProseMirror DOM, không gọi command TipTap trực tiếp. */
async function pressModKey(box: HTMLElement, key: "b" | "i") {
  const event = new KeyboardEvent("keydown", {
    key,
    code: `Key${key.toUpperCase()}`,
    ...(MOD_LA_CMD ? { metaKey: true } : { ctrlKey: true }),
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    box.focus();
    box.dispatchEvent(event);
  });
  const ten = MOD_LA_CMD ? "Cmd" : "Ctrl";
  assert.equal(event.defaultPrevented, true, `${ten}+${key.toUpperCase()} phải được TipTap Mod keymap xử lý`);
}

test("Mod+B/Mod+I dispatch vào editor TipTap thật ⇒ chữ gõ sau đó thành đậm/nghiêng", async () => {
  const seen: string[] = [];
  try {
    await dungLen({ onChangeMarkdown: (md) => seen.push(md) });
    const box = editorBox();
    await pressModKey(box, "b");
    await act(async () => {
      await userEvent.type(box, "chữ đậm");
    });
    assert.match(seen.at(-1) ?? "", /\*\*chữ đậm\*\*/, "Mod+B phải định dạng CHỮ GÕ SAU phím tắt");

    await pressModKey(box, "b"); // tắt bold trước khi kiểm italic, tránh markdown `***...***` lẫn hai mark.
    await pressModKey(box, "i");
    await act(async () => {
      await userEvent.type(box, " chữ nghiêng");
    });
    assert.match(seen.at(-1) ?? "", /\*chữ nghiêng\*/, "Mod+I phải định dạng CHỮ GÕ SAU phím tắt");
  } finally {
    cleanup();
  }
});

test("Enter tạo đoạn văn mới, Shift+Enter tạo xuống dòng trong CÙNG đoạn — hai cú pháp Markdown khác nhau", async () => {
  const seen: string[] = [];
  try {
    await dungLen({ onChangeMarkdown: (md) => seen.push(md) });
    await act(async () => {
      await userEvent.type(editorBox(), "đoạn một{Enter}đoạn hai");
    });
    const sauEnter = seen.at(-1) ?? "";
    // Đoạn mới — cách nhau bằng MỘT dòng trống (chuẩn Markdown), KHÔNG phải hard break.
    assert.match(sauEnter, /đoạn một\n\nđoạn hai/);

    seen.length = 0;
    await act(async () => {
      await userEvent.type(editorBox(), "{Enter}{Enter}dòng một{Shift>}{Enter}{/Shift}dòng hai");
    });
    const sauShiftEnter = seen.at(-1) ?? "";
    // Hard break — hai dấu cách cuối dòng rồi xuống dòng (KHÔNG phải \n\n của đoạn mới).
    assert.match(sauShiftEnter, /dòng một {2}\ndòng hai/);
  } finally {
    cleanup();
  }
});

test("D30 (`.ai/DR-web-hoc-vien-v1.md` §10) — ô soạn có `role=\"textbox\"` và `aria-multiline=\"true\"` (đo 12/09 tối: cây a11y không thấy nó là ô nhập)", async () => {
  try {
    await dungLen({});
    const box = editorBox();
    assert.equal(box.getAttribute("role"), "textbox");
    assert.equal(box.getAttribute("aria-multiline"), "true");
  } finally {
    cleanup();
  }
});

test("`disabled` ⇒ ô soạn KHÔNG cho gõ (khoá cùng lúc với các input khác của form)", async () => {
  try {
    await dungLen({ disabled: true });
    assert.equal(editorBox().getAttribute("contenteditable"), "false");
    for (const label of ["Đậm", "Nghiêng", "Danh sách chấm", "Danh sách số"]) {
      assert.equal(
        (screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled,
        true,
        `nút ${label} phải khoá khi disabled`,
      );
    }
  } finally {
    cleanup();
  }
});
