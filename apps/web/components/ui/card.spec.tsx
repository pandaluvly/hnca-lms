import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { Card, CardBody, CardHeader } from "./card.js";

test("Card Thường (mặc định): viền 1px --border, nền card, bo --radius-lg, không viền primary", () => {
  const { container } = render(<Card>x</Card>);
  try {
    const card = container.firstElementChild as HTMLElement;
    assert.equal(card.getAttribute("data-variant"), "thuong");
    for (const cls of ["border", "border-border", "bg-card", "rounded-[var(--radius-lg)]"]) {
      assert.ok(card.classList.contains(cls), `thiếu lớp ${cls}`);
    }
    assert.ok(!card.classList.contains("border-primary"));
    assert.ok(!card.classList.contains("border-[1.5px]"));
  } finally {
    cleanup();
  }
});

test("Card Nổi bật: viền 1.5px --primary, thay hẳn viền thường", () => {
  const { container } = render(<Card variant="noi-bat">x</Card>);
  try {
    const card = container.firstElementChild as HTMLElement;
    assert.equal(card.getAttribute("data-variant"), "noi-bat");
    assert.ok(card.classList.contains("border-[1.5px]"));
    assert.ok(card.classList.contains("border-primary"));
    assert.ok(![...card.classList].some((c) => c.endsWith("!")), "không dùng `!` để ép màu viền; rule nền nằm trong @layer base");
    assert.ok(!card.classList.contains("border-border"));
    assert.ok(!card.classList.contains("border"));
  } finally {
    cleanup();
  }
});

test("Card nhận className của nơi gọi đè lên mặc định (viền success của thẻ 'đã hoàn thành' vẫn thắng)", () => {
  const { container } = render(<Card className="border-success-ink">x</Card>);
  try {
    const card = container.firstElementChild as HTMLElement;
    assert.ok(card.classList.contains("border-success-ink"));
    assert.ok(!card.classList.contains("border-border"));
  } finally {
    cleanup();
  }
});

test("CardBody đệm 20 (p-5)", () => {
  render(<CardBody data-testid="body">x</CardBody>);
  try {
    assert.ok(screen.getByTestId("body").classList.contains("p-5"));
  } finally {
    cleanup();
  }
});

test("CardHeader: tiêu đề h2 mặc định bậc Tiêu đề thẻ; as='h3' đổi cấp; id gắn vào heading", () => {
  const { rerender } = render(<CardHeader title="Việc cần làm" id="x" />);
  try {
    const h2 = screen.getByRole("heading", { level: 2, name: "Việc cần làm" });
    assert.equal(h2.id, "x");
    assert.ok(h2.classList.contains("kieu-title-sm"));
    rerender(<CardHeader title="Việc cần làm" as="h3" />);
    assert.ok(screen.getByRole("heading", { level: 3, name: "Việc cần làm" }));
    assert.equal(screen.queryAllByRole("heading", { level: 2 }).length, 0);
  } finally {
    cleanup();
  }
});

test("CardHeader: không có eyebrow thì không vẽ nhãn; có thì bậc Eyebrow màu --color-text-tertiary", () => {
  const { rerender } = render(<Card><CardHeader title="T" /></Card>);
  try {
    assert.ok(document.querySelector(".kieu-label-sm") === null, "không eyebrow khi không truyền");
    rerender(<Card><CardHeader eyebrow="Lớp của tôi" title="T" /></Card>);
    const eyebrow = screen.getByText("Lớp của tôi");
    assert.ok(eyebrow.classList.contains("kieu-label-sm"));
    assert.ok(eyebrow.classList.contains("uppercase"));
    assert.ok(eyebrow.classList.contains("text-text-tertiary"));
  } finally {
    cleanup();
  }
});

test("CardHeader trong Card Nổi bật: eyebrow đổi sang --primary qua data-variant của thẻ cha", () => {
  render(<Card variant="noi-bat"><CardHeader eyebrow="Buổi tiếp theo" title="Buổi 3" /></Card>);
  try {
    const eyebrow = screen.getByText("Buổi tiếp theo");
    assert.ok(eyebrow.classList.contains("group-data-[variant=noi-bat]/card:text-primary"));
    const card = eyebrow.closest("[data-variant]");
    assert.equal(card?.getAttribute("data-variant"), "noi-bat");
    assert.ok(card?.classList.contains("group/card"), "thẻ cha phải là group/card để CSS đổi màu eyebrow");
  } finally {
    cleanup();
  }
});
