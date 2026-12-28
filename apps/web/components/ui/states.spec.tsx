/**
 * Skeleton tải trang hiện TRỄ và nội dung thật mờ vào
 * (`.ai/DC-web-het-nhay-noi-dung.md`, dòng "Skeleton trễ" và "Reduced-motion").
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { renderWithRouter } from "../../test/kit.js";
import { CohortHomeLoadingState, EmptyState, ErrorState, ForbiddenState, LoadingState, MyCohortsLoadingState, ReadyMain, StaffSessionsLoadingState, SuccessState } from "./states.js";

const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "app", "globals.css"), "utf8");

function rule(selector: string): string {
  const found = new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(found, `thiếu ${selector} trong globals.css`);
  return found[1] ?? "";
}

test("LoadingState mang lớp hn-hien-tre; lớp đó trễ đúng --motion-duration-slow và giữ opacity 0 trong lúc trễ", () => {
  const { container } = render(<LoadingState />);
  try {
    const busy = container.querySelector("[aria-busy]");
    assert.ok(busy);
    assert.ok(busy.classList.contains("hn-hien-tre"));
    const body = rule(".hn-hien-tre");
    assert.match(body, /var\(--motion-duration-base\)\s+var\(--motion-easing-enter\)\s+var\(--motion-duration-slow\)\s+backwards/);
    assert.doesNotMatch(body, /\d+m?s\b/);
    assert.match(readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "app", "tokens.generated.css"), "utf8"), /--motion-duration-slow:\s*350ms/);
    const keyframes = /@keyframes hn-mo-dan\s*\{\s*from\s*\{([^}]*)\}/.exec(css);
    assert.match(keyframes?.[1] ?? "", /opacity:\s*0/);
    assert.equal(screen.getByText("Đang tải…").textContent, "Đang tải…");
  } finally {
    cleanup();
  }
});

test("skeleton riêng giữ hình dạng của ba màn tải nhiều nhất", () => {
  const { container } = render(<><MyCohortsLoadingState /><CohortHomeLoadingState /><StaffSessionsLoadingState /></>);
  try {
    assert.equal(container.querySelectorAll("[aria-busy='true']").length, 3);
    assert.equal(screen.getByText("Đang tải lớp của tôi…").className, "sr-only");
    assert.equal(screen.getByText("Đang tải trang lớp…").className, "sr-only");
    assert.equal(screen.getByText("Đang tải buổi học…").className, "sr-only");
  } finally {
    cleanup();
  }
});

test("ReadyMain là <main> mang hn-vao-khoi và giữ class của nơi gọi", () => {
  const { container } = render(<ReadyMain className="mx-auto p-4">nội dung</ReadyMain>);
  try {
    const main = container.querySelector("main");
    assert.ok(main);
    assert.ok(main.classList.contains("hn-vao-khoi"));
    assert.ok(main.classList.contains("mx-auto"));
    assert.equal(main.textContent, "nội dung");
  } finally {
    cleanup();
  }
});

test("ErrorState giữ tiêu đề mặc định, nhưng dùng tiêu đề riêng thay vì render cả hai", () => {
  const { rerender } = render(<ErrorState message="Không nối được máy chủ." />);
  try {
    assert.equal(screen.getByText("Không tải được dữ liệu").textContent, "Không tải được dữ liệu");

    rerender(<ErrorState title="Không tìm thấy mã check-in" message="Quét lại QR." />);
    assert.equal(screen.getByText("Không tìm thấy mã check-in").textContent, "Không tìm thấy mã check-in");
    assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  } finally {
    cleanup();
  }
});

test("prefers-reduced-motion ép cả animation-delay về 0, không kéo dài thời gian chờ skeleton", () => {
  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(block);
  assert.match(block[1] ?? "", /animation-delay:\s*0s !important/);
});

test("EmptyState: khối căn trái, nền --color-surface-page, bo --radius, đệm 16; tiêu đề semibold, mô tả bậc Nội dung nhỏ", () => {
  const { container } = render(<EmptyState title="Chưa có việc" description="Việc mới sẽ hiện ở đây." />);
  try {
    const khoi = container.firstElementChild as HTMLElement;
    for (const cls of ["bg-background", "rounded-[var(--radius)]", "p-4", "text-left"]) {
      assert.ok(khoi.classList.contains(cls), `thiếu lớp ${cls}`);
    }
    assert.ok(!khoi.classList.contains("text-center"), "không căn giữa");
    const tieuDe = screen.getByText("Chưa có việc");
    assert.ok(tieuDe.classList.contains("kieu-than-strong"));
    const moTa = screen.getByText("Việc mới sẽ hiện ở đây.");
    assert.ok(moTa.classList.contains("kieu-body-admin"));
    assert.ok(!moTa.classList.contains("mx-auto"));
  } finally {
    cleanup();
  }
});

test("EmptyState: hành động căn trái, đứng dưới mô tả; không có thì không vẽ khung hành động", () => {
  const { container, rerender } = render(<EmptyState title="T" description="M" action={<a href="/x">Về lớp</a>} />);
  try {
    const link = screen.getByRole("link", { name: "Về lớp" });
    const hang = link.parentElement as HTMLElement;
    assert.ok(hang.classList.contains("justify-start"));
    assert.ok(!hang.classList.contains("justify-center"));
    assert.ok(screen.getByText("M").compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
    rerender(<EmptyState title="T" description="M" />);
    assert.equal(container.querySelectorAll("div").length, 1);
  } finally {
    cleanup();
  }
});

test("SuccessState: role status, nền success-fill, icon ẩn khỏi trình đọc, tiêu đề + mô tả + hành động", () => {
  try {
    render(<SuccessState title="Đã tải lên bai.pdf" description="Bài CHƯA được nộp." action={<a href="/lop">Về lớp</a>} />);
    const khoi = screen.getByRole("status");
    assert.ok(khoi.classList.contains("bg-success-fill"));
    assert.ok(screen.getByText("Đã tải lên bai.pdf").classList.contains("text-success-ink"));
    assert.ok(screen.getByText("Bài CHƯA được nộp."));
    assert.ok(screen.getByRole("link", { name: "Về lớp" }));
    assert.equal(khoi.querySelector("svg")?.getAttribute("aria-hidden"), "true");
  } finally {
    cleanup();
  }
});

test("SuccessState: chỉ tiêu đề thì không dựng mô tả hay vùng hành động", () => {
  try {
    render(<SuccessState title="Xong" />);
    assert.equal(screen.getByRole("status").children.length, 1);
  } finally {
    cleanup();
  }
});

test("ErrorState, ForbiddenState, EmptyState: câu mô tả dùng --color-text-secondary", () => {
  try {
    renderWithRouter(
      <>
        <ErrorState message="Lỗi tải." />
        <ForbiddenState message="Không có quyền." />
        <EmptyState title="Trống" description="Chưa có gì." />
      </>,
    );
    for (const cau of ["Lỗi tải.", "Không có quyền.", "Chưa có gì."]) {
      const p = screen.getByText(cau);
      assert.ok(p.classList.contains("text-text-secondary"), `${cau} phải dùng text-text-secondary`);
      assert.ok(!p.classList.contains("text-text-tertiary"), `${cau}: câu mô tả là chữ phụ, không phải metadata`);
    }
  } finally {
    cleanup();
  }
});
