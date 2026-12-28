/** Ngăn "Quy chuẩn viết bài" (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H10) và các thẻ chữ ở cột phải của trình soạn (H8). */
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CotQuyChuan } from "./CotQuyChuan.js";
import { NganQuyChuan } from "./NganQuyChuan.js";

afterEach(() => cleanup());

function Chu() {
  const [mo, setMo] = useState(false);
  const nut = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={nut} type="button" onClick={() => setMo(true)}>Quy chuẩn viết bài</button>
      <button type="button">Nút khác</button>
      <NganQuyChuan open={mo} onClose={() => setMo(false)} nutMo={nut} />
    </div>
  );
}

const moNgan = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Quy chuẩn viết bài" }));
  return screen.findByRole("dialog", { name: "Quy chuẩn viết bài" });
};

test("ngăn: tên từ tiêu đề, nút Đóng bên phải tiêu đề, ba nhóm đúng tiêu đề và đủ 6 + 5 + 2 mục", async () => {
  render(<Chu />);
  assert.ok(screen.queryByRole("dialog") === null, "chưa mở thì không có hộp");
  const ngan = await moNgan();
  assert.equal(ngan.getAttribute("aria-modal"), "true");
  const nhom = within(ngan).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
  assert.deepEqual(nhom, [
    "Định dạng (máy dựa vào để Bé Thông đọc đúng)",
    "An toàn và riêng tư (vi phạm thì bài cần sửa)",
    "Giọng văn",
  ]);
  assert.deepEqual(within(ngan).getAllByRole("list").map((l) => within(l).getAllByRole("listitem").length), [6, 5, 2]);
  const hangDau = within(ngan).getByRole("button", { name: "Đóng" }).parentElement;
  assert.match(hangDau?.className ?? "", /\bitems-center\b/, "nút Đóng canh giữa dọc với tiêu đề");
  assert.ok(within(ngan).getByText("Bài từ 300 chữ có ít nhất 2 mục H2; mỗi mục nên dưới 500 chữ."));
  assert.ok(within(ngan).getByText("Không link giới thiệu (affiliate), quảng cáo bán hàng."));
  assert.ok(within(ngan).getByText("Kể chuyện xưng “mình”, “tôi” thì ghi tên người kể ở đầu đoạn."));
  const dau = within(ngan).getByRole("heading", { level: 2 });
  assert.ok(dau.compareDocumentPosition(within(ngan).getByRole("button", { name: "Đóng" })) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.match(ngan.className, /sm:w-\[var\(--hnca-ngan-quy-chuan\)\]/);
  assert.match(ngan.className, /\bw-full\b/, "dưới 640px chiếm cả chiều rộng");
});

test("ngăn: focus vào nút Đóng khi mở; Tab xoay vòng trong ngăn, không ra nút Nút khác", async () => {
  render(<Chu />);
  const ngan = await moNgan();
  const dong = within(ngan).getByRole("button", { name: "Đóng" });
  await waitFor(() => assert.ok(document.activeElement === dong, "focus đúng chỗ"));
  await userEvent.tab();
  assert.ok(ngan.contains(document.activeElement), "Tab không rời ngăn");
  await userEvent.tab({ shift: true });
  assert.ok(ngan.contains(document.activeElement), "Shift+Tab không rời ngăn");
});

test("ngăn: Esc đóng và trả focus về nút mở", async () => {
  render(<Chu />);
  await moNgan();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử"));
  assert.ok(document.activeElement === screen.getByRole("button", { name: "Quy chuẩn viết bài" }), "focus/phần tử đúng chỗ");
});

test("ngăn: nút Đóng đóng và trả focus về nút mở, kể cả khi lúc mở nút không giữ focus (Safari không focus nút khi bấm)", async () => {
  render(<Chu />);
  fireEvent.click(screen.getByRole("button", { name: "Quy chuẩn viết bài" }));
  const ngan = await screen.findByRole("dialog", { name: "Quy chuẩn viết bài" });
  await userEvent.click(within(ngan).getByRole("button", { name: "Đóng" }));
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử"));
  assert.ok(document.activeElement === screen.getByRole("button", { name: "Quy chuẩn viết bài" }), "focus/phần tử đúng chỗ");
});

test("ngăn: bấm lớp phủ đóng; bấm trong ngăn hay kéo bôi chữ từ trong ra lớp phủ thì không đóng", async () => {
  render(<Chu />);
  const ngan = await moNgan();
  await userEvent.click(within(ngan).getByText("Giọng văn"));
  assert.ok(screen.getByRole("dialog"), "bấm trong ngăn không đóng");
  const lopPhu = ngan.parentElement!;
  fireEvent.mouseDown(ngan);
  fireEvent.click(lopPhu);
  assert.ok(screen.getByRole("dialog"), "nhấn chuột trong ngăn, nhả ở lớp phủ: không đóng");
  fireEvent.mouseDown(lopPhu);
  fireEvent.click(lopPhu);
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử"));
  assert.ok(document.activeElement === screen.getByRole("button", { name: "Quy chuẩn viết bài" }), "focus/phần tử đúng chỗ");
});

test("ngăn: mở lại sau khi đóng vẫn đủ nội dung và focus vào nút Đóng", async () => {
  render(<Chu />);
  await moNgan();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null, "không còn phần tử"));
  const ngan = await moNgan();
  await waitFor(() => assert.ok(document.activeElement === within(ngan).getByRole("button", { name: "Đóng" }), "focus đúng chỗ"));
});

const cot = (laStaff: boolean, goiYKhoa = false) =>
  render(
    <CotQuyChuan
      nhom={null}
      onNhom={() => {}}
      nhomKhoa={goiYKhoa}
      loiNhom={null}
      goiY="Câu của tôi"
      onGoiY={() => {}}
      goiYKhoa={goiYKhoa}
      dong={[]}
      laStaff={laStaff}
      chiSua={false}
    />,
  );

test("cột phải: thẻ Nhóm bài có caption cho học viên, staff không có", () => {
  const CAU = "Bài của học viên mặc định vào “Chia sẻ từ học viên”. Người duyệt có thể đổi nhóm khi duyệt.";
  cot(false);
  assert.ok(screen.getByText(CAU));
  cleanup();
  cot(true);
  assert.ok(screen.queryByText(CAU) === null, "không còn phần tử");
});

test("cột phải: thẻ Hỏi Bé Thông bỏ hai đoạn mô tả; thứ tự tiêu đề → ô → dòng hint kèm bộ đếm → caption câu chung", () => {
  cot(false);
  assert.ok(screen.queryByText(/Cuối bài có ô Hỏi Bé Thông/) === null, "không còn phần tử");
  assert.ok(screen.queryByText(/Để trống thì ô hỏi dùng câu chung/) === null, "không còn phần tử");
  const the = screen.getByRole("heading", { name: "Hỏi Bé Thông" }).closest("div")!;
  const o = within(the).getByLabelText("Câu gợi ý (không bắt buộc)");
  assert.equal((o as HTMLTextAreaElement).value, "Câu của tôi");
  const hint = within(the).getByText("Hiện ở cuối bài. Học viên bấm “Hỏi Bé Thông” thì câu này điền sẵn vào ô hỏi.");
  assert.equal(hint.parentElement!.textContent, "Hiện ở cuối bài. Học viên bấm “Hỏi Bé Thông” thì câu này điền sẵn vào ô hỏi.11/300");
  assert.equal(hint.nextElementSibling!.textContent, "11/300", "bộ đếm ở bên phải hint");
  const caption = within(the).getByText("Để trống thì cuối bài hiện câu chung: “Hỏi Bé Thông cách áp dụng bài này vào việc của anh/chị.”");
  assert.ok(o.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(hint.compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(the.firstElementChild!.textContent, "Hỏi Bé Thông", "tiêu đề đứng đầu thẻ");
});

test("cột phải: ô câu gợi ý bị khoá ⇒ hint là \"Nhờ người duyệt đổi.\", không có bộ đếm", () => {
  cot(false, true);
  const the = screen.getByRole("heading", { name: "Hỏi Bé Thông" }).closest("div")!;
  assert.ok(within(the).getByText("Nhờ người duyệt đổi."));
  assert.ok(within(the).queryByText(/\/300/) === null, "không còn phần tử");
});
