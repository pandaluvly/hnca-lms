import assert from "node:assert/strict";
import test from "node:test";
import { useRef, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useModalBehavior } from "./use-modal-behavior.js";

function Hop({ ten, onEscape, children }: { ten: string; onEscape: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalBehavior({ active: true, containerRef: ref, onEscape });
  return (
    <div ref={ref} role="dialog" aria-label={ten} tabIndex={-1}>
      {children}
    </div>
  );
}

test("Tab: nút ẩn (hidden / display:none) ở cuối hộp không được coi là phần tử cuối", async () => {
  try {
    render(
      <Hop ten="Hộp" onEscape={() => {}}>
        <button type="button">Đầu</button>
        <button type="button">Cuối thật</button>
        <div hidden>
          <button type="button">Ẩn bằng hidden</button>
        </div>
        <button type="button" style={{ display: "none" }}>
          Ẩn bằng display
        </button>
        <div style={{ visibility: "hidden" }}>
          <button type="button">Ẩn bằng visibility</button>
        </div>
      </Hop>,
    );
    const cuoi = screen.getByRole("button", { name: "Cuối thật" });
    await act(async () => { cuoi.focus(); });
    await act(async () => { await userEvent.tab(); });
    assert.equal(document.activeElement?.textContent, "Đầu", "Tab từ nút cuối đang hiện phải vòng về nút đầu");
    await act(async () => { await userEvent.tab({ shift: true }); });
    assert.equal(document.activeElement?.textContent, "Cuối thật", "Shift+Tab từ đầu về nút cuối đang hiện, không vào nút ẩn");
  } finally {
    cleanup();
  }
});

test("Con đặt lại visibility:visible trong cha visibility:hidden vẫn là phần tử cuối", async () => {
  try {
    render(
      <Hop ten="Hộp" onEscape={() => {}}>
        <button type="button">Đầu</button>
        <div style={{ visibility: "hidden" }}>
          <button type="button" style={{ visibility: "visible" }}>
            Cuối hiện lại
          </button>
        </div>
      </Hop>,
    );
    await act(async () => { screen.getByRole("button", { name: "Đầu" }).focus(); });
    await act(async () => { await userEvent.tab({ shift: true }); });
    assert.equal(document.activeElement?.textContent, "Cuối hiện lại");
  } finally {
    cleanup();
  }
});

test("Mở hộp: focus vào phần tử đầu đang hiện, bỏ qua nút ẩn đứng trước", async () => {
  try {
    render(
      <Hop ten="Hộp" onEscape={() => {}}>
        <div style={{ display: "none" }}>
          <button type="button">Ẩn</button>
        </div>
        <button type="button">Hiện</button>
      </Hop>,
    );
    assert.equal(document.activeElement?.textContent, "Hiện");
  } finally {
    cleanup();
  }
});

test("Hai hộp chồng nhau: Escape chỉ đóng hộp trên cùng; bấm lần nữa mới tới hộp dưới", async () => {
  const dong: string[] = [];
  function HaiHop({ coTren }: { coTren: boolean }) {
    return (
      <>
        <Hop ten="Dưới" onEscape={() => dong.push("dưới")}>
          <button type="button">Nút dưới</button>
        </Hop>
        {coTren ? (
          <Hop ten="Trên" onEscape={() => dong.push("trên")}>
            <button type="button">Nút trên</button>
          </Hop>
        ) : null}
      </>
    );
  }
  try {
    const { rerender } = render(<HaiHop coTren />);
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.deepEqual(dong, ["trên"], "hộp dưới mở trước nên nghe phím trước; vẫn chỉ hộp trên được đóng");
    rerender(<HaiHop coTren={false} />);
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.deepEqual(dong, ["trên", "dưới"]);
  } finally {
    cleanup();
  }
});

test("Escape đã được phần tử bên trong xử lý (preventDefault) ⇒ hộp không đóng", async () => {
  let dong = 0;
  try {
    render(
      <Hop ten="Hộp" onEscape={() => { dong += 1; }}>
        <input
          aria-label="Ô có menu"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        />
      </Hop>,
    );
    await act(async () => { screen.getByLabelText("Ô có menu").focus(); });
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.equal(dong, 0);
  } finally {
    cleanup();
  }
});
