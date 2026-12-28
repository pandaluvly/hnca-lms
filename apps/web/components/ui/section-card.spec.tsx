import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { SectionCard } from "./section-card.js";

test("SectionCard: Card Thường — h2 chữ thường mang tiêu đề, gắn nhãn cho section, không dải nền, không icon", () => {
  try {
    render(<SectionCard title="Sắp tới" className="lg:col-start-1"><p>Nội dung</p></SectionCard>);
    const heading = screen.getByRole("heading", { level: 2, name: "Sắp tới" });
    const section = screen.getByRole("region", { name: "Sắp tới" });
    assert.ok(section.tagName === "SECTION");
    assert.ok(section.getAttribute("aria-labelledby") === heading.id && heading.id !== "");
    assert.equal(section.getAttribute("data-variant"), "thuong");
    for (const cls of ["bg-card", "border", "lg:col-start-1"]) {
      assert.ok(section.classList.contains(cls), `thiếu lớp ${cls}`);
    }
    assert.ok(heading.classList.contains("kieu-title-sm"));
    for (const cls of ["bg-secondary", "uppercase"]) assert.ok(!heading.classList.contains(cls), `không còn ${cls}`);
    assert.ok(heading.querySelector("svg") === null, "không icon ở tiêu đề thẻ");
    assert.ok(section.contains(screen.getByText("Nội dung")));
  } finally {
    cleanup();
  }
});

test("SectionCard: eyebrow tuỳ chọn nằm trên tiêu đề; bodyClassName đè đệm thân", () => {
  try {
    render(<SectionCard title="Lịch" eyebrow="Lớp K01" bodyClassName="p-0"><p>Nội dung</p></SectionCard>);
    const eyebrow = screen.getByText("Lớp K01");
    const heading = screen.getByRole("heading", { level: 2, name: "Lịch" });
    assert.ok(eyebrow.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING);
    const body = screen.getByText("Nội dung").parentElement!;
    assert.ok(body.classList.contains("p-0"));
    assert.ok(!body.classList.contains("px-5"));
  } finally {
    cleanup();
  }
});
