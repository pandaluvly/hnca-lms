import assert from "node:assert/strict";
import test from "node:test";
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { datKhungNhin } from "../../test/kit.js";
import { tatCoLyDo } from "../../test/nut-tat.js";
import { Dialog, type DialogProps } from "./dialog.js";

function Cua({ busy = false, tone, onConfirm = () => {}, withInitial = false, children }: Partial<Pick<DialogProps, "busy" | "tone" | "children">> & { onConfirm?: () => void; withInitial?: boolean }) {
  const [open, setOpen] = useState(false);
  const oRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Mở hộp</button>
      <button type="button">Nút sau lớp phủ</button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Rút Lan khỏi lớp?"
        description="Học viên sẽ không vào lớp được nữa."
        busy={busy}
        tone={tone}
        cancelLabel="Giữ lại"
        confirm={{ label: "Xác nhận rút", onClick: onConfirm, disabled: busy }}
        initialFocusRef={withInitial ? oRef : undefined}
      >
        {children ?? (
          <>
            <input aria-label="Đầu" />
            <input ref={oRef} aria-label="Lý do" />
          </>
        )}
      </Dialog>
    </>
  );
}

async function mo() {
  await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Mở hộp" })); });
  return screen.getByRole("dialog");
}

test("Dialog: role, aria-modal, tên từ tiêu đề, mô tả nối aria-describedby, vẽ qua portal vào body", async () => {
  try {
    const { container } = render(<Cua />);
    assert.equal(screen.queryAllByRole("dialog").length, 0, "đóng thì không có hộp");
    const dialog = await mo();
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    assert.equal(dialog.getAttribute("aria-labelledby"), within(dialog).getByRole("heading", { name: "Rút Lan khỏi lớp?" }).id);
    const mota = within(dialog).getByText("Học viên sẽ không vào lớp được nữa.");
    assert.equal(dialog.getAttribute("aria-describedby"), mota.id);
    assert.ok(screen.getByRole("dialog", { name: "Rút Lan khỏi lớp?" }));
    assert.equal(container.querySelector('[role="dialog"]'), null, "hộp nằm ngoài cây của nơi gọi");
    assert.ok(document.body.contains(dialog));
  } finally {
    cleanup();
  }
});

test("Dialog: ngoài AppShell (không có [data-khu]) vẫn vẽ, là con trực tiếp của body", async () => {
  try {
    render(<Cua />);
    const dialog = await mo();
    assert.equal(dialog.closest("[data-khu]"), null);
    assert.equal(dialog.parentElement?.parentElement, document.body, "scrim là con của body");
  } finally {
    cleanup();
  }
});

test("Dialog: không có mô tả thì không có aria-describedby", async () => {
  try {
    render(<Dialog open onClose={() => {}} title="Chỉ tiêu đề" />);
    assert.equal(screen.getByRole("dialog").hasAttribute("aria-describedby"), false);
  } finally {
    cleanup();
  }
});

test("Dialog: khung theo token (nền surface, viền, bo lớn, bóng, rộng tối đa 480) và lớp phủ token --scrim", async () => {
  try {
    render(<Cua />);
    const dialog = await mo();
    for (const cls of ["bg-card", "border-border", "rounded-[var(--radius-lg)]", "shadow-elevation-2", "max-w-[480px]", "p-5", "overflow-y-auto", "max-h-full"]) {
      assert.ok(dialog.classList.contains(cls), `thiếu ${cls}`);
    }
    const phu = dialog.parentElement!;
    assert.ok(phu.classList.contains("bg-overlay-scrim"));
    assert.ok(!phu.className.includes("foreground/40"), "lớp phủ đi qua token, không viết lại foreground/40");
    assert.ok(phu.classList.contains("p-4"), "cách mép 16 ở điện thoại");
    assert.ok(phu.className.includes("z-[var(--z-modal)]"));
  } finally {
    cleanup();
  }
});

test("Dialog: hàng hành động — Huỷ là secondary, nút chính primary (kiểu thường) hoặc danger (kiểu rủi ro)", async () => {
  try {
    const { unmount } = render(<Cua />);
    let dialog = await mo();
    assert.ok(within(dialog).getByRole("button", { name: "Giữ lại" }).classList.contains("bg-secondary"));
    assert.ok(within(dialog).getByRole("button", { name: "Xác nhận rút" }).classList.contains("bg-primary"));
    unmount();
    render(<Cua tone="risk" />);
    dialog = await mo();
    assert.ok(within(dialog).getByRole("button", { name: "Xác nhận rút" }).classList.contains("bg-destructive"));
  } finally {
    cleanup();
  }
});

test("Dialog: mở ⇒ focus vào phần tử đầu tiên trong hộp; có initialFocusRef thì vào đúng phần tử đó", async () => {
  try {
    const { unmount } = render(<Cua />);
    let dialog = await mo();
    assert.ok(document.activeElement === within(dialog).getByLabelText("Đầu"), "phần tử focus được đầu tiên");
    unmount();
    render(<Cua withInitial />);
    dialog = await mo();
    assert.ok(document.activeElement === within(dialog).getByLabelText("Lý do"), "initialFocusRef thắng phần tử đầu tiên");
  } finally {
    cleanup();
  }
});

test("Dialog: Tab xoay vòng trong hộp, Shift+Tab từ phần tử đầu về nút cuối; không rơi ra nút sau lớp phủ", async () => {
  try {
    render(<Cua />);
    const dialog = await mo();
    const lyDo = within(dialog).getByLabelText("Đầu");
    const xacNhan = within(dialog).getByRole("button", { name: "Xác nhận rút" });
    await act(async () => { xacNhan.focus(); });
    await act(async () => { await userEvent.tab(); });
    assert.ok(document.activeElement === lyDo, "Tab từ nút cuối về phần tử đầu");
    await act(async () => { await userEvent.tab({ shift: true }); });
    assert.ok(document.activeElement === xacNhan, "Shift+Tab từ phần tử đầu về nút cuối");
    assert.ok(dialog.contains(document.activeElement));
  } finally {
    cleanup();
  }
});

test("Dialog: Escape đóng hộp và trả focus về đúng nút đã mở (không phải nút đã focus sẵn)", async () => {
  try {
    render(<Cua />);
    const nutMo = screen.getByRole("button", { name: "Mở hộp" });
    const dialog = await mo();
    // Click để focus sẵn trên nút mở ⇒ đưa focus vào hộp rồi mới Escape, nếu không test xanh dù thiếu bước trả focus.
    await act(async () => { within(dialog).getByRole("button", { name: "Giữ lại" }).focus(); });
    assert.ok(document.activeElement !== nutMo);
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === nutMo, "focus về nút đã mở");
  } finally {
    cleanup();
  }
});

test("Dialog: nút Huỷ đóng hộp và trả focus về nút đã mở", async () => {
  try {
    render(<Cua />);
    const nutMo = screen.getByRole("button", { name: "Mở hộp" });
    const dialog = await mo();
    await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Giữ lại" })); });
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === nutMo);
  } finally {
    cleanup();
  }
});

test("Dialog: đang gửi ⇒ Escape không đóng, Huỷ khoá, focus giữ ở chính hộp và Tab không đẩy focus ra ngoài", async () => {
  try {
    render(<Cua busy><button type="button" disabled>Khoá</button></Cua>);
    const dialog = await mo();
    assert.equal((within(dialog).getByRole("button", { name: "Giữ lại" }) as HTMLButtonElement).disabled, true);
    assert.ok(document.activeElement === dialog, "không còn gì focus được ⇒ focus ở hộp");
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.ok(screen.getByRole("dialog"), "Escape không đóng khi đang gửi");
    await act(async () => { await userEvent.tab(); });
    assert.ok(document.activeElement === dialog);
    await act(async () => { await userEvent.tab({ shift: true }); });
    assert.ok(document.activeElement === dialog);
  } finally {
    cleanup();
  }
});

test("Dialog: mở khoá cuộn nền, đóng trả lại", async () => {
  try {
    document.body.style.overflow = "auto";
    render(<Cua />);
    const dialog = await mo();
    assert.equal(document.body.style.overflow, "hidden");
    await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Giữ lại" })); });
    assert.equal(document.body.style.overflow, "auto");
  } finally {
    document.body.style.overflow = "";
    cleanup();
  }
});

test("Dialog: bấm nút chính gọi confirm.onClick", async () => {
  try {
    let so = 0;
    render(<Cua onConfirm={() => { so += 1; }} />);
    const dialog = await mo();
    await act(async () => { await userEvent.click(within(dialog).getByRole("button", { name: "Xác nhận rút" })); });
    assert.equal(so, 1);
  } finally {
    cleanup();
  }
});

test("Dialog: confirm tắt có disabledReasonId ⇒ aria-disabled + aria-describedby tới câu lý do, bấm không gọi onClick; không có id ⇒ vẫn disabled như cũ", async () => {
  try {
    let so = 0;
    const { rerender } = render(
      <Dialog open onClose={() => {}} title="Rút Lan khỏi lớp?" confirm={{ label: "Xác nhận rút", onClick: () => { so += 1; }, disabled: true, disabledReasonId: "ly-do" }}>
        <p id="ly-do">Nhập lý do rút để xác nhận.</p>
      </Dialog>,
    );
    const nut = within(screen.getByRole("dialog")).getByRole("button", { name: "Xác nhận rút" });
    tatCoLyDo(nut, "Nhập lý do rút để xác nhận.");
    await act(async () => { await userEvent.click(nut); });
    assert.equal(so, 0);
    rerender(
      <Dialog open onClose={() => {}} title="Rút Lan khỏi lớp?" confirm={{ label: "Xác nhận rút", onClick: () => { so += 1; }, disabled: true }} />,
    );
    const cu = within(screen.getByRole("dialog")).getByRole("button", { name: "Xác nhận rút" });
    assert.equal(cu.hasAttribute("disabled"), true);
    assert.equal(cu.hasAttribute("aria-disabled"), false);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Bấm ra ngoài (scrim) = huỷ; hàng nút xếp dọc dưới 640px, ngang từ 640px (`.ai/DC-khop-figma-diem-danh.md` T2)
// ---------------------------------------------------------------------------------------------------------------------

function hopMo(props: Partial<DialogProps> = {}) {
  const dong = { so: 0 };
  render(
    <Dialog
      open
      onClose={() => { dong.so += 1; }}
      title="Rút Lan khỏi lớp?"
      cancelLabel="Giữ lại"
      confirm={{ label: "Xác nhận rút", onClick: () => {} }}
      {...props}
    >
      <p>Nội dung trong hộp</p>
    </Dialog>,
  );
  const hop = screen.getByRole("dialog");
  return { dong, hop, scrim: hop.parentElement as HTMLElement };
}

test("Dialog: bấm vào vùng scrim gọi onClose", async () => {
  try {
    const { dong, scrim } = hopMo();
    await act(async () => { await userEvent.click(scrim); });
    assert.equal(dong.so, 1);
  } finally {
    cleanup();
  }
});

test("Dialog: bấm trong hộp (chữ, tiêu đề, khoảng trống của hộp) không gọi onClose", async () => {
  try {
    const { dong, hop } = hopMo();
    await act(async () => { await userEvent.click(screen.getByText("Nội dung trong hộp")); });
    await act(async () => { await userEvent.click(within(hop).getByRole("heading", { name: "Rút Lan khỏi lớp?" })); });
    await act(async () => { await userEvent.click(hop); });
    assert.equal(dong.so, 0);
  } finally {
    cleanup();
  }
});

test("Dialog: đang gửi (busy) thì bấm scrim không gọi onClose", async () => {
  try {
    const { dong, scrim } = hopMo({ busy: true });
    await act(async () => { await userEvent.click(scrim); });
    assert.equal(dong.so, 0);
    assert.ok(screen.getByRole("dialog"));
  } finally {
    cleanup();
  }
});

test("Dialog: mousedown trong hộp rồi click ở scrim (kéo bôi chữ ra ngoài) không gọi onClose; mousedown rồi click cùng ở scrim thì gọi", async () => {
  try {
    const { dong, hop, scrim } = hopMo();
    await act(async () => {
      fireEvent.mouseDown(screen.getByText("Nội dung trong hộp"));
      fireEvent.click(scrim);
    });
    assert.equal(dong.so, 0, "bắt đầu trong hộp, thả ngoài scrim: không đóng");
    await act(async () => {
      fireEvent.click(scrim);
    });
    assert.equal(dong.so, 0, "click không có mousedown trên scrim: không đóng");
    await act(async () => {
      fireEvent.mouseDown(scrim);
      fireEvent.click(scrim);
    });
    assert.equal(dong.so, 1);
    assert.ok(hop.isConnected);
  } finally {
    cleanup();
  }
});

test("Dialog: hàng nút mặc định xếp dọc, từ sm xếp ngang căn phải; nút rộng hết ở điện thoại, co theo chữ từ sm", () => {
  try {
    const { hop } = hopMo();
    const huy = within(hop).getByRole("button", { name: "Giữ lại" });
    const chinh = within(hop).getByRole("button", { name: "Xác nhận rút" });
    const hang = huy.parentElement!;
    assert.ok(chinh.parentElement === hang);
    for (const cls of ["flex", "flex-col", "gap-2", "sm:flex-row", "sm:justify-end"]) assert.ok(hang.classList.contains(cls), `hàng nút thiếu ${cls}`);
    assert.ok(!hang.classList.contains("flex-row"), "mặc định không xếp ngang");
    for (const cls of ["w-full", "min-h-[var(--hnca-control-lg)]", "sm:w-auto"]) assert.ok(chinh.classList.contains(cls), `nút chính thiếu ${cls}`);
    for (const cls of ["w-full", "min-h-[var(--hnca-control-md)]", "sm:w-auto"]) assert.ok(huy.classList.contains(cls), `nút huỷ thiếu ${cls}`);
    // Chiều cao theo Figma ở mọi cỡ màn: không còn lớp hạ xuống 44 từ sm.
    for (const nut of [chinh, huy]) assert.ok(!Array.from(nut.classList).some((cls) => cls === "sm:min-h-11"), "không hạ chiều cao từ sm");
  } finally {
    cleanup();
  }
});

test("Dialog: thứ tự Tab theo thứ tự nhìn thấy — dưới 640px nút chính rồi Huỷ (trên xuống dưới), từ 640px Huỷ rồi nút chính (trái sang phải)", () => {
  const tenNut = (hop: HTMLElement): string[] => Array.from(hop.querySelectorAll("button")).map((nut) => nut.textContent ?? "");
  const khoiPhuc = datKhungNhin(false);
  try {
    assert.deepEqual(tenNut(hopMo().hop), ["Xác nhận rút", "Giữ lại"], "điện thoại: nút chính ở trên, Huỷ ở dưới");
  } finally {
    cleanup();
    khoiPhuc();
  }
  const khoiPhucRong = datKhungNhin(true);
  try {
    assert.deepEqual(tenNut(hopMo().hop), ["Giữ lại", "Xác nhận rút"], "từ 640px: Huỷ bên trái, nút chính bên phải");
  } finally {
    cleanup();
    khoiPhucRong();
  }
});

test("Dialog: không có confirm ⇒ chỉ một nút Huỷ, rộng hết và cao 48 ở điện thoại", async () => {
  const khoiPhuc = datKhungNhin(false);
  try {
    const { hop } = hopMo({ confirm: undefined });
    const nut = within(hop).getAllByRole("button");
    assert.equal(nut.length, 1);
    assert.ok(nut[0]!.classList.contains("w-full"));
    assert.ok(nut[0]!.classList.contains("min-h-[var(--hnca-control-md)]"));
  } finally {
    cleanup();
    khoiPhuc();
  }
});

test("Dialog: dưới 640px Tab đi từ nút chính xuống Huỷ rồi xoay về đầu hộp", async () => {
  const khoiPhuc = datKhungNhin(false);
  try {
    const { hop } = hopMo();
    const chinh = within(hop).getByRole("button", { name: "Xác nhận rút" });
    const huy = within(hop).getByRole("button", { name: "Giữ lại" });
    assert.ok(document.activeElement === chinh, "focus ban đầu ở phần tử đầu tiên = nút chính (nút trên cùng)");
    await act(async () => { await userEvent.tab(); });
    assert.ok(document.activeElement === huy);
    await act(async () => { await userEvent.tab(); });
    assert.ok(document.activeElement === chinh);
  } finally {
    cleanup();
    khoiPhuc();
  }
});
