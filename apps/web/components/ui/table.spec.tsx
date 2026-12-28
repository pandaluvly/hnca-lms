import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./table.js";

function Mau({ className }: { className?: string }) {
  return (
    <Table caption="Số câu mỗi ngày" className={className}>
      <TableHead>
        <TableHeaderCell>Ngày</TableHeaderCell>
        <TableHeaderCell align="right">Số câu</TableHeaderCell>
      </TableHead>
      <TableBody>
        <TableRow className="bg-warning-fill">
          <TableCell>29/09/2026</TableCell>
          <TableCell align="right">50</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>28/09/2026</TableCell>
          <TableCell align="right">0</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

test("Table: caption ẩn nhưng đọc được, đặt tên cho bảng; ô tiêu đề là th scope=col", () => {
  try {
    render(<Mau />);
    const bang = screen.getByRole("table", { name: "Số câu mỗi ngày" });
    const caption = bang.querySelector("caption");
    assert.ok(caption !== null);
    assert.ok(caption.classList.contains("sr-only"));
    const tieuDe = within(bang).getAllByRole("columnheader");
    assert.deepEqual(tieuDe.map((th) => th.textContent), ["Ngày", "Số câu"]);
    for (const th of tieuDe) assert.equal(th.getAttribute("scope"), "col");
  } finally {
    cleanup();
  }
});

test("Table: khung là Card bo lớn overflow-hidden; className của nơi dùng đi vào khung", () => {
  try {
    render(<Mau className="hidden lg:block" />);
    const khung = screen.getByRole("table").parentElement!;
    for (const cls of ["rounded-[var(--radius-lg)]", "overflow-hidden", "bg-card", "border-border", "hidden", "lg:block"]) {
      assert.ok(khung.classList.contains(cls), `khung thiếu ${cls}`);
    }
  } finally {
    cleanup();
  }
});

test("Table: ô tiêu đề nền surface-muted, chữ phụ, đệm 12, viền dưới; ô thường chữ chính, đệm 12, viền dưới", () => {
  try {
    render(<Mau />);
    const th = screen.getAllByRole("columnheader")[0]!;
    for (const cls of ["bg-surface-muted", "text-text-secondary", "font-medium", "kieu-body-admin", "p-3", "border-b", "border-border"]) {
      assert.ok(th.classList.contains(cls), `th thiếu ${cls}`);
    }
    const td = screen.getAllByRole("cell")[0]!;
    for (const cls of ["text-foreground", "kieu-body-admin", "p-3", "border-b", "border-border"]) {
      assert.ok(td.classList.contains(cls), `td thiếu ${cls}`);
    }
  } finally {
    cleanup();
  }
});

test("Table: hàng cuối không viền (thân bảng tắt border-b của ô hàng cuối); căn phải và class hàng đi vào đúng phần tử", () => {
  try {
    render(<Mau />);
    const bang = screen.getByRole("table");
    const than = bang.querySelector("tbody")!;
    assert.ok(than.className.includes("[&>tr:last-child>td]:border-b-0"));
    const hang = within(bang).getAllByRole("row");
    assert.equal(hang.length, 3);
    assert.ok(hang[1]!.classList.contains("bg-warning-fill"));
    assert.ok(within(hang[1]!).getAllByRole("cell")[1]!.classList.contains("text-right"));
    assert.ok(within(bang).getAllByRole("columnheader")[1]!.classList.contains("text-right"));
  } finally {
    cleanup();
  }
});
