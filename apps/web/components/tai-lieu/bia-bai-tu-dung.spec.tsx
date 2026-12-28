/** Bìa bài của mục Tài liệu (DC H6): ảnh thật hay bìa tự dựng, màu theo nhóm, mã bài, ba bậc theo bề rộng ô. */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { AnhBia } from "./AnhBia.js";
import { BiaBaiTuDung } from "./BiaBaiTuDung.js";
import { NHOM_LOC } from "../../lib/tai-lieu.js";

const goc = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-slot='bia-tu-dung']")!;
const ban = (container: HTMLElement, slot: string) => goc(container).querySelector<HTMLElement>(`[data-slot='${slot}']`);
const kieu = (el: HTMLElement | null, thuocTinh: "fontSize" | "top" | "right") => el!.style[thuocTinh];

test("AnhBia: có ảnh ⇒ chỉ ảnh thật; không có ảnh ⇒ bìa tự dựng; ảnh lỗi tải ⇒ chuyển sang bìa tự dựng", () => {
  const co = render(<AnhBia url="https://r2.example/bia.png" tieuDe="Bài A" nhom="giao-viec" ma="A3" />);
  assert.equal(co.container.querySelector("img")?.getAttribute("src"), "https://r2.example/bia.png");
  assert.ok(co.container.querySelector("[data-slot='bia-tu-dung']") === null, "có ảnh bìa thì không dựng bìa");
  fireEvent.error(co.container.querySelector("img")!);
  assert.ok(co.container.querySelector("img") === null, "ảnh lỗi ⇒ bỏ ảnh");
  assert.ok(co.container.querySelector("[data-slot='bia-tu-dung']") !== null, "ảnh lỗi ⇒ bìa tự dựng");
  cleanup();

  const khong = render(<AnhBia url={null} tieuDe="Bài A" nhom="giao-viec" ma="A3" />);
  assert.ok(khong.container.querySelector("img") === null);
  assert.ok(khong.container.querySelector("[data-slot='bia-tu-dung']") !== null);
  cleanup();
});

test("hộp chữ nhãn nhóm và chân bìa cao đúng khung 540:5775 (30) và 540:5778 (29) ở cỡ chữ 24", () => {
  const { container } = render(<BiaBaiTuDung tieuDe="Viết đề bài trước khi giao AI" nhom="lam-viec-voi-ai" ma="A3" />);
  const lineHeight = (slot: string) => (container.querySelector(`[data-slot='${slot}']`) as HTMLElement).style.lineHeight;
  assert.equal(Math.round(Number(lineHeight("bia-nhan")) * 24), 30);
  assert.ok(Math.abs(Number(lineHeight("bia-chan")) * 24 - 29) < 0.5);
  cleanup();
});

test("bìa tự dựng là trang trí: aria-hidden, không có ảnh nào", () => {
  const { container } = render(<BiaBaiTuDung tieuDe="Viết đề bài trước khi giao AI" nhom="lam-viec-voi-ai" ma="A3" />);
  assert.equal(goc(container).getAttribute("aria-hidden"), "true");
  assert.ok(container.querySelector("img, svg, canvas") === null);
  cleanup();
});

test("nền theo nhóm: mỗi nhóm đúng một lớp màu `bg-category-N`, không bao giờ N = 1", () => {
  const mong: Record<string, number> = {
    "lam-viec-voi-ai": 5, "noi-dung-thuong-hieu": 3, "tai-lieu-tro-ly": 6, "ky-thuat": 7, "giao-viec": 4, "van-hanh": 2,
    "khach-hang": 8, "nen-tang": 8, "tra-cuu": 8, "chia-se": 8, "buoi-mentor": 8,
  };
  for (const nhom of [...NHOM_LOC.map((n) => n.slug), "buoi-mentor"]) {
    const { container } = render(<BiaBaiTuDung tieuDe="Tiêu đề" nhom={nhom} ma="A3" />);
    const lop = goc(container).className.match(/\bbg-category-\d\b/g) ?? [];
    assert.deepEqual(lop, [`bg-category-${mong[nhom]}`], `nhóm ${nhom}`);
    cleanup();
  }
  for (const nhom of [null, "nhom-la"]) {
    const { container } = render(<BiaBaiTuDung tieuDe="Tiêu đề" nhom={nhom} />);
    assert.deepEqual(goc(container).className.match(/\bbg-category-\d\b/g), ["bg-category-8"], `nhóm ${String(nhom)}`);
    cleanup();
  }
});

test("mã bài: null, thiếu hoặc rỗng ⇒ không vẽ mã ở cả hai bản; có mã ⇒ bản đủ vẽ mã chìm, bản gọn vẽ mã đặc", () => {
  for (const ma of [null, undefined, "", "  "]) {
    const { container } = render(<BiaBaiTuDung tieuDe="Tiêu đề" nhom="giao-viec" ma={ma} />);
    assert.ok(ban(container, "bia-ma-chim") === null, `ma=${JSON.stringify(ma)}: không mã chìm`);
    assert.ok(ban(container, "bia-ma") === null, `ma=${JSON.stringify(ma)}: không mã ở bản gọn`);
    assert.ok(ban(container, "bia-gon")!.querySelector("[data-slot='bia-o-vuong']") !== null, "bản gọn không mã vẫn có ô vuông");
    cleanup();
  }
  const { container } = render(<BiaBaiTuDung tieuDe="Tiêu đề" nhom="giao-viec" ma=" A3 " />);
  assert.equal(ban(container, "bia-ma-chim")!.textContent, "A3");
  assert.match(ban(container, "bia-ma-chim")!.style.color, /color-mix\(.*var\(--color-text-on-scrim\) 14%, transparent\)/, "mã chìm: chữ trắng (token) độ mờ 14%");
  assert.equal(ban(container, "bia-ma")!.textContent, "A3");
  assert.equal(ban(container, "bia-ma")!.style.color, "", "bản gọn: mã đặc, ăn màu chữ trắng của ô");
  cleanup();
});

test("cỡ mã chìm: 1–2 ký tự cỡ 420, từ 3 ký tự cỡ 300 (tỉ lệ khung 1200); neo mép phải cách 56", () => {
  const dung = (ma: string, co: string, dinh: string) => {
    const { container } = render(<BiaBaiTuDung tieuDe="Tiêu đề" nhom="giao-viec" ma={ma} />);
    const chim = ban(container, "bia-ma-chim");
    assert.equal(kieu(chim, "fontSize"), co, `${ma}: cỡ`);
    assert.equal(kieu(chim, "top"), dinh, `${ma}: đỉnh`);
    assert.equal(kieu(chim, "right"), "4.6667cqw", `${ma}: mép phải`);
    cleanup();
  };
  dung("A", "35cqw", "27.0833cqw");
  dung("A3", "35cqw", "27.0833cqw");
  dung("A8B", "25cqw", "36.25cqw");
  dung("F10", "25cqw", "36.25cqw");
});

test("cỡ tiêu đề theo độ dài: ≤ 45 ký tự cỡ 76, ≤ 90 cỡ 60, dài hơn cỡ 52 (đặt cao hơn 10); tối đa bốn dòng", () => {
  const dung = (soKyTu: number, co: string, dinh: string) => {
    const { container } = render(<BiaBaiTuDung tieuDe={"a".repeat(soKyTu)} nhom="giao-viec" />);
    const td = ban(container, "bia-tieu-de")!;
    assert.equal(kieu(td, "fontSize"), co, `${soKyTu} ký tự: cỡ`);
    assert.equal(kieu(td, "top"), dinh, `${soKyTu} ký tự: đỉnh`);
    assert.ok(td.className.includes("line-clamp-4"), "cắt ở bốn dòng");
    cleanup();
  };
  dung(45, "6.3333cqw", "19.1667cqw");
  dung(46, "5cqw", "19.1667cqw");
  dung(90, "5cqw", "19.1667cqw");
  dung(91, "4.3333cqw", "18.3333cqw");
});

test("ba bậc theo bề rộng ô: bản đủ từ 320, nhãn nhóm + ô vuông + vạch + dòng chân từ 480, bản gọn dưới 320", () => {
  const { container } = render(<BiaBaiTuDung tieuDe="Viết đề bài trước khi giao AI" nhom="lam-viec-voi-ai" ma="A3" />);
  assert.ok(goc(container).className.includes("@container"), "ô tự là vùng container query");
  const day = ban(container, "bia-day-du")!;
  assert.ok(day.className.includes("hidden") && day.className.includes("@min-[320px]:block"));
  const tu480 = ban(container, "bia-chi-tu-480")!;
  assert.ok(tu480.className.includes("hidden") && tu480.className.includes("@min-[480px]:block"));
  assert.equal(tu480.querySelector("[data-slot='bia-nhan']")!.textContent, "LÀM VIỆC VỚI AI HẰNG NGÀY");
  assert.ok(tu480.querySelector("[data-slot='bia-o-vuong']") !== null);
  assert.ok(tu480.querySelector("[data-slot='bia-vach']") !== null);
  assert.equal(tu480.querySelector("[data-slot='bia-chan']")!.textContent, "Hưng Nghiệp Cùng AI · Tài liệu");
  assert.ok(day.querySelector("[data-slot='bia-tieu-de']") !== null && !tu480.contains(day.querySelector("[data-slot='bia-tieu-de']")), "tiêu đề và mã chìm có từ 320");
  assert.ok(ban(container, "bia-gon")!.className.includes("@min-[320px]:hidden"), "bản gọn chỉ dưới 320");
  assert.ok(ban(container, "bia-gon")!.querySelector("[data-slot='bia-nhan'], [data-slot='bia-chan'], [data-slot='bia-tieu-de']") === null, "bản gọn không có chữ ngoài mã");
  cleanup();
});

test("bài không nhóm: không nhãn, không ô vuông ở bản đủ; vẫn có vạch + dòng chân + tiêu đề; bản gọn vẫn có ô vuông", () => {
  const { container } = render(<BiaBaiTuDung tieuDe="Ghi chép buổi mentor tuần đầu" nhom={null} />);
  const tu480 = ban(container, "bia-chi-tu-480")!;
  assert.ok(tu480.querySelector("[data-slot='bia-nhan']") === null);
  assert.ok(tu480.querySelector("[data-slot='bia-o-vuong']") === null);
  assert.ok(tu480.querySelector("[data-slot='bia-vach']") !== null);
  assert.ok(tu480.querySelector("[data-slot='bia-chan']") !== null);
  assert.equal(ban(container, "bia-tieu-de")!.textContent, "Ghi chép buổi mentor tuần đầu");
  assert.ok(ban(container, "bia-gon")!.querySelector("[data-slot='bia-o-vuong']") !== null);
  cleanup();
});
