import assert from "node:assert/strict";
import test from "node:test";
import { render, screen } from "@testing-library/react";
import DangNhapLoiPage from "./page.js";
import { LOI_CHUNG, MA_LOI_DA_BIET, thongDiepLoiDangNhap } from "./thong-diep-loi.js";

type Query = Record<string, string | string[] | undefined>;

async function renderPage(query: Query): Promise<HTMLElement> {
  render(await DangNhapLoiPage({ searchParams: Promise.resolve(query) }));
  return screen.getByRole("main");
}

test("state_mismatch ⇒ lời giải thích phiên bị gián đoạn, h1 và nút Đăng nhập lại", async () => {
  const main = await renderPage({ error: "state_mismatch" });

  assert.deepEqual(screen.getAllByRole("heading").map((h) => [h.tagName, h.textContent]), [["H1", "Chưa đăng nhập được"]]);
  assert.ok(
    screen.getByText(
      "Phiên đăng nhập bị gián đoạn — thường do mở đăng nhập ở hai tab hoặc để quá lâu. Đóng các tab khác rồi đăng nhập lại.",
    ),
  );
  assert.equal(screen.getByRole("link", { name: "Đăng nhập lại" }).getAttribute("href"), "/dang-nhap");
  const card = screen.getByRole("heading", { level: 1 }).closest("[data-variant='thuong']");
  assert.ok(card !== null, "h1 phải nằm trong Card Thường");
  assert.match(card.className, /max-w-\[358px\]/);
  assert.ok(main.contains(card));
});

test("§4: logo nằm trong thẻ; h1 không icon; có dòng 'Vẫn lỗi? Nhắn đội ngũ HNCA.' là chữ trơn", async () => {
  await renderPage({ error: "state_mismatch" });
  const h1 = screen.getByRole("heading", { level: 1 });
  const card = h1.closest(".bg-card");
  assert.ok(card !== null);
  assert.ok(card.contains(screen.getByRole("img", { name: "Hưng Nghiệp Cùng AI" })), "Logo trong thẻ");
  assert.ok(h1.querySelector("svg") === null, "h1 không icon");
  const dong = screen.getByText("Vẫn lỗi? Nhắn đội ngũ HNCA.");
  assert.ok(card.contains(dong));
  assert.ok(dong.querySelector("a") === null, "chữ trơn, không link");
  assert.ok(dong.closest("a") === null, "chữ trơn");
  const thuTu = [screen.getByRole("img", { name: "Hưng Nghiệp Cùng AI" }), h1, screen.getByText(/Phiên đăng nhập bị gián đoạn/), screen.getByRole("link", { name: "Đăng nhập lại" }), dong];
  for (let i = 0; i < thuTu.length - 1; i += 1) {
    assert.ok(thuTu[i]!.compareDocumentPosition(thuTu[i + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING, `thứ tự ${i}`);
  }
});

test("nội dung nằm trong một ô nền trắng (card) cùng với h1, lời nhắn và nút", async () => {
  await renderPage({ error: "state_mismatch" });
  const card = screen.getByRole("heading", { level: 1 }).closest(".bg-card");
  assert.ok(card !== null, "h1 phải nằm trong ô bg-card");
  assert.ok(card.contains(screen.getByRole("link", { name: "Đăng nhập lại" })));
  assert.ok(card.contains(screen.getByText(/Phiên đăng nhập bị gián đoạn/)));
});

test("mọi mã đã biết có lời riêng, khác lời chung, và không in lại chính mã đó", async () => {
  assert.ok(MA_LOI_DA_BIET.length >= 15);
  for (const ma of MA_LOI_DA_BIET) {
    const loi = thongDiepLoiDangNhap(ma);
    assert.notEqual(loi, LOI_CHUNG, ma);
    assert.ok(!loi.includes(ma), ma);

    const { unmount } = render(await DangNhapLoiPage({ searchParams: Promise.resolve({ error: ma }) }));
    assert.ok(screen.getByText(loi), ma);
    assert.ok(!screen.getByRole("main").textContent?.includes(ma), `${ma} bị in ra màn hình`);
    unmount();
  }
});

test("mã lạ, rỗng, thiếu, lặp hai lần ⇒ lời chung và không hiện chuỗi gốc", async () => {
  const GOC = "Invalid state: 9f3a-RAW <b>x</b>";
  const ca: Query[] = [
    { error: GOC },
    { error: "" },
    {},
    { error: ["state_mismatch", "state_mismatch"] },
    { error: "STATE_MISMATCH" },
    { error: " state_mismatch" },
    { error: "__proto__" },
    { error: "constructor" },
    { error: "toString" },
  ];
  for (const query of ca) {
    const { unmount } = render(await DangNhapLoiPage({ searchParams: Promise.resolve(query) }));
    const main = screen.getByRole("main");
    assert.ok((main.textContent ?? "").includes(LOI_CHUNG), JSON.stringify(query));
    assert.ok(!(main.textContent ?? "").includes("9f3a-RAW"), JSON.stringify(query));
    assert.equal(main.querySelector("b"), null, JSON.stringify(query));
    unmount();
  }
});

test("error_description và tham số khác không bao giờ lên màn hình", async () => {
  const main = await renderPage({
    error: "state_mismatch",
    error_description: "Mô tả gốc RAW-DESC",
    next: "https://evil.test/RAW-NEXT",
  });
  const text = main.textContent ?? "";
  assert.ok(!text.includes("RAW-DESC"));
  assert.ok(!text.includes("RAW-NEXT"));
  assert.equal(screen.getByRole("link", { name: "Đăng nhập lại" }).getAttribute("href"), "/dang-nhap");
});
