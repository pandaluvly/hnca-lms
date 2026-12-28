import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button, ButtonLink } from "./button.js";

test("Button không truyền loading: giữ cấu trúc cũ, không aria-busy, không bọc thêm phần tử", () => {
  try {
    render(<Button>Lưu</Button>);
    const nut = screen.getByRole("button", { name: "Lưu" }) as HTMLButtonElement;
    assert.equal(nut.getAttribute("aria-busy"), null);
    assert.equal(nut.disabled, false);
    assert.equal(nut.children.length, 0, "nhãn là text trực tiếp của nút");
    assert.equal(nut.querySelector("svg"), null);
  } finally {
    cleanup();
  }
});

test("Button loading=false: bấm được, không busy, không icon quay", () => {
  try {
    render(
      <Button loading={false} loadingText="Đang lưu…">
        Lưu
      </Button>,
    );
    const nut = screen.getByRole("button", { name: "Lưu" }) as HTMLButtonElement;
    assert.equal(nut.disabled, false);
    assert.equal(nut.getAttribute("aria-busy"), null);
    assert.equal(nut.querySelector("svg.animate-spin"), null, "không quay khi chưa gửi");
    const lopCho = nut.querySelector("svg")?.parentElement;
    assert.ok(lopCho?.classList.contains("invisible") && lopCho.getAttribute("aria-hidden") === "true", "lớp 'đang gửi' chỉ giữ chỗ, ẩn khỏi mắt và trình đọc");
    assert.equal(screen.queryAllByText("Đang lưu…").length, 1);
  } finally {
    cleanup();
  }
});

test("Button loading không có loadingText và chưa gửi: không dựng lớp 'đang gửi'", () => {
  try {
    render(<Button loading={false}>Lưu</Button>);
    assert.ok(screen.getByRole("button", { name: "Lưu" }).querySelector("svg") === null);
  } finally {
    cleanup();
  }
});

test("Button loading ⇒ disabled + aria-busy, icon quay ẩn khỏi trình đọc, chữ đổi sang loadingText", () => {
  try {
    render(
      <Button loading loadingText="Đang lưu…">
        Lưu
      </Button>,
    );
    const nut = screen.getByRole("button", { name: "Đang lưu…" }) as HTMLButtonElement;
    assert.equal(nut.disabled, true);
    assert.equal(nut.getAttribute("aria-busy"), "true");
    const icon = nut.querySelector("svg");
    assert.ok(icon !== null);
    assert.equal(icon.getAttribute("aria-hidden"), "true");
    assert.ok(icon.classList.contains("animate-spin"));
    assert.ok(screen.queryByRole("button", { name: "Lưu" }) === null, "nhãn cũ không còn là tên của nút");
  } finally {
    cleanup();
  }
});

test("Button loading không có loadingText: giữ nhãn cũ làm tên nút", () => {
  try {
    render(<Button loading>Gửi bài</Button>);
    const nut = screen.getByRole("button", { name: "Gửi bài" }) as HTMLButtonElement;
    assert.equal(nut.disabled, true);
    assert.equal(nut.getAttribute("aria-busy"), "true");
    assert.ok(nut.querySelector("svg.animate-spin"));
  } finally {
    cleanup();
  }
});

test("Button loading: lớp nhãn thường vẫn chiếm chỗ (invisible) để kích thước nút không đổi", () => {
  try {
    render(
      <Button loading loadingText="Đang lưu…">
        Lưu hồ sơ
      </Button>,
    );
    const nut = screen.getByRole("button");
    const nhanCu = screen.getByText("Lưu hồ sơ");
    assert.ok(nhanCu.classList.contains("invisible"));
    assert.equal(nhanCu.getAttribute("aria-hidden"), "true");
    assert.ok(nut.classList.contains("min-h-[var(--hnca-control-lg)]"), "chiều cao tối thiểu giữ nguyên (primary 52)");
  } finally {
    cleanup();
  }
});

test("Button disabled riêng vẫn disabled khi loading=false", () => {
  try {
    render(
      <Button loading={false} disabled>
        Lưu
      </Button>,
    );
    assert.equal((screen.getByRole("button") as HTMLButtonElement).disabled, true);
  } finally {
    cleanup();
  }
});

test("prefers-reduced-motion toàn cục ép animation-duration về 0.01ms nên icon quay đứng yên", () => {
  const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "app", "globals.css"), "utf8");
  const khoi = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(khoi, "thiếu khối prefers-reduced-motion");
  assert.match(khoi[1] ?? "", /\*,[\s\S]*animation-duration:\s*0\.01ms\s*!important/);
  assert.match(khoi[1] ?? "", /animation-iteration-count:\s*1\s*!important/);
});

test("Button: cả ba cỡ dùng style kieu-label, không tự đặt cỡ chữ", () => {
  try {
    render(
      <>
        <Button size="lg">Lớn</Button>
        <Button size="md">Vừa</Button>
        <Button size="sm">Nhỏ</Button>
      </>,
    );
    for (const ten of ["Lớn", "Vừa", "Nhỏ"]) {
      const lop = screen.getByRole("button", { name: ten }).className;
      assert.ok(lop.split(/\s+/).includes("kieu-label"), lop);
      assert.ok(!/(^|\s)text-(\[|xs|sm|base|md|lg)/.test(lop), lop);
    }
  } finally {
    cleanup();
  }
});

// Figma `Button` 63:15: chiều cao theo kiểu, không phụ thuộc cỡ màn hay `size`.
const CHIEU_CAO: ReadonlyArray<readonly ["primary" | "danger" | "secondary" | "ghost" | "google", string, string]> = [
  ["primary", "min-h-[var(--hnca-control-lg)]", "min-h-[var(--hnca-control-md)]"],
  ["danger", "min-h-[var(--hnca-control-lg)]", "min-h-[var(--hnca-control-md)]"],
  ["secondary", "min-h-[var(--hnca-control-md)]", "min-h-[var(--hnca-control-lg)]"],
  ["ghost", "min-h-[var(--hnca-control-md)]", "min-h-[var(--hnca-control-lg)]"],
  ["google", "min-h-[var(--hnca-control-md)]", "min-h-[var(--hnca-control-lg)]"],
];
for (const [variant, dung, sai] of CHIEU_CAO) {
  for (const size of ["sm", "md", "lg"] as const) {
    test(`Button ${variant} cỡ ${size}: cao tối thiểu ${dung === "min-h-[var(--hnca-control-md)]" ? 48 : 52}px theo Figma, không phụ thuộc size`, () => {
      try {
        render(
          <Button variant={variant} size={size}>
            Nút
          </Button>,
        );
        const nut = screen.getByRole("button");
        assert.ok(nut.classList.contains(dung), `thiếu ${dung}`);
        assert.ok(!nut.classList.contains(sai), `không được có ${sai}`);
        assert.ok(!nut.classList.contains("min-h-11"), "chiều cao 44 cũ đã bỏ");
      } finally {
        cleanup();
      }
    });
  }
}

test("ButtonLink dùng chung chiều cao theo kiểu với Button", () => {
  try {
    render(
      <>
        <ButtonLink href="/a">Chính</ButtonLink>
        <ButtonLink href="/b" variant="secondary">
          Phụ
        </ButtonLink>
      </>,
    );
    assert.ok(screen.getByRole("link", { name: "Chính" }).classList.contains("min-h-[var(--hnca-control-lg)]"));
    assert.ok(screen.getByRole("link", { name: "Phụ" }).classList.contains("min-h-[var(--hnca-control-md)]"));
  } finally {
    cleanup();
  }
});

// Trạng thái tắt theo ui-patterns §3b: nền + viền + chữ tắt theo từng kiểu, KHÔNG làm mờ cả nút.
const TAT: ReadonlyArray<readonly ["primary" | "danger" | "secondary" | "ghost" | "google", readonly string[], readonly string[]]> = [
  ["primary", ["bg-surface-disabled", "text-text-on-disabled"], ["bg-primary", "hover:bg-primary-ink", "border-border-disabled"]],
  ["danger", ["bg-surface-disabled", "text-text-on-disabled"], ["bg-destructive", "hover:brightness-95", "border-border-disabled"]],
  ["secondary", ["bg-surface-disabled", "border-border-disabled", "text-text-on-disabled"], ["bg-secondary", "hover:bg-accent"]],
  ["google", ["bg-surface-disabled", "border-border-disabled", "text-text-on-disabled"], ["bg-google-surface", "border-google-stroke", "text-google-ink"]],
  ["ghost", ["bg-transparent", "text-text-on-disabled"], ["text-primary", "hover:bg-accent", "bg-surface-disabled", "border-border-disabled"]],
];
for (const [variant, co, khong] of TAT) {
  for (const cach of ["disabled", "aria-disabled"] as const) {
    test(`Button ${variant} tắt bằng ${cach}: mang màu tắt, không opacity, không còn màu bật/hover`, () => {
      try {
        render(
          <Button variant={variant} {...(cach === "disabled" ? { disabled: true } : { "aria-disabled": true })}>
            Nút
          </Button>,
        );
        const lop = screen.getByRole("button").className.split(/\s+/);
        for (const c of co) assert.ok(lop.includes(c), `thiếu ${c}: ${lop.join(" ")}`);
        for (const c of khong) assert.ok(!lop.includes(c), `không được có ${c}`);
        assert.ok(!lop.some((c) => c.includes("opacity-") && !c.startsWith("[&_svg]")), `nút tắt không được mờ: ${lop.join(" ")}`);
        assert.ok(!lop.includes("active:scale-[0.98]"), "nút tắt không có hiệu ứng nhấn");
      } finally {
        cleanup();
      }
    });
  }
}

test("Button loading mang màu bật, không mang lớp tắt (kể cả khi kèm disabled)", () => {
  try {
    render(
      <Button loading disabled loadingText="Đang lưu…">
        Lưu
      </Button>,
    );
    const nut = screen.getByRole("button", { name: "Đang lưu…" });
    assert.equal((nut as HTMLButtonElement).disabled, true);
    const lop = nut.className.split(/\s+/);
    assert.ok(lop.includes("bg-primary"));
    for (const c of ["bg-surface-disabled", "text-text-on-disabled", "border-border-disabled"]) assert.ok(!lop.includes(c), `loading không được mang ${c}`);
    assert.ok(!lop.some((c) => c.includes("opacity-")), "loading không mờ");
  } finally {
    cleanup();
  }
});

test("Button bật: không mang lớp tắt", () => {
  try {
    render(<Button>Lưu</Button>);
    const lop = screen.getByRole("button").className.split(/\s+/);
    assert.ok(lop.includes("bg-primary") && lop.includes("active:scale-[0.98]"));
    assert.ok(!lop.includes("bg-surface-disabled"));
  } finally {
    cleanup();
  }
});

test("Button aria-disabled: vẫn nhận focus nhưng bấm không gọi onClick và không gửi form", async () => {
  const user = userEvent.setup();
  let goi = 0;
  let gui = 0;
  try {
    render(
      <form onSubmit={(e) => { e.preventDefault(); gui += 1; }}>
        <Button type="submit" aria-disabled="true" onClick={() => { goi += 1; }}>
          Vào lớp ngay
        </Button>
      </form>,
    );
    const nut = screen.getByRole("button", { name: "Vào lớp ngay" }) as HTMLButtonElement;
    assert.equal(nut.disabled, false, "không dùng disabled thật để còn focus được");
    nut.focus();
    assert.equal(document.activeElement, nut);
    await act(async () => { await user.click(nut); });
    await act(async () => { await user.keyboard("{Enter}"); });
    assert.equal(goi, 0, "onClick không được gọi");
    assert.equal(gui, 0, "form không được gửi");
  } finally {
    cleanup();
  }
});

test("globals.css: luật toàn trang cho [disabled] chỉ còn con trỏ, không opacity", () => {
  const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "app", "globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const khoi = /\[disabled\],\s*\[aria-disabled="true"\]\s*\{([^}]*)\}/.exec(css);
  assert.ok(khoi, "thiếu luật [disabled]");
  assert.match(khoi[1] ?? "", /cursor:\s*not-allowed/);
  assert.ok(!/opacity/.test(khoi[1] ?? ""), "luật toàn trang không được làm mờ");
});
