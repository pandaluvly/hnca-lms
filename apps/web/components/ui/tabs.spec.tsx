import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabList, TabPanel, tabId, tabPillClass, type TabItem } from "./tabs.js";

const ITEMS: TabItem[] = [
  { key: "a", label: "Buổi học" },
  { key: "b", label: "Nhân sự" },
  { key: "c", label: "Cài đặt" },
];

function Bo({ items = ITEMS, dau = "a", shared = false }: { items?: TabItem[]; dau?: string; shared?: boolean }) {
  const [chon, setChon] = useState(dau);
  return (
    <>
      <TabList items={items} value={chon} onChange={setChon} baseId="t" label="Mục của lớp" shared={shared} />
      {shared ? (
        <TabPanel baseId="t" tabKey={chon} shared>Nội dung {chon}</TabPanel>
      ) : (
        items.map((t) => <TabPanel key={t.key} baseId="t" tabKey={t.key} hidden={t.key !== chon}>Nội dung {t.key}</TabPanel>)
      )}
    </>
  );
}

test("TabList: tablist có aria-label; mỗi thẻ role=tab có aria-selected và aria-controls trỏ đúng panel", () => {
  try {
    render(<Bo />);
    assert.ok(screen.getByRole("tablist", { name: "Mục của lớp" }));
    const tabs = screen.getAllByRole("tab");
    assert.deepEqual(tabs.map((t) => t.getAttribute("aria-selected")), ["true", "false", "false"]);
    for (const t of tabs) {
      const panel = document.getElementById(t.getAttribute("aria-controls")!);
      assert.ok(panel !== null, "aria-controls trỏ tới phần tử có thật");
      assert.equal(panel.getAttribute("role"), "tabpanel");
      assert.equal(panel.getAttribute("aria-labelledby"), t.id);
    }
    assert.equal(tabs[0]!.id, tabId("t", "a"));
  } finally {
    cleanup();
  }
});

test("TabList: roving tabindex — chỉ thẻ đang chọn nằm trong thứ tự Tab", async () => {
  const user = userEvent.setup();
  try {
    render(<Bo />);
    assert.deepEqual(screen.getAllByRole("tab").map((t) => t.tabIndex), [0, -1, -1]);
    await user.click(screen.getByRole("tab", { name: "Nhân sự" }));
    assert.deepEqual(screen.getAllByRole("tab").map((t) => t.tabIndex), [-1, 0, -1]);
    assert.equal(screen.getByRole("tab", { name: "Nhân sự" }).getAttribute("aria-selected"), "true");
  } finally {
    cleanup();
  }
});

test("TabList: không thẻ nào đang chọn ở hàng ⇒ thẻ đầu vẫn vào được bằng phím Tab", () => {
  try {
    render(<Bo dau="ngoai-hang" />);
    assert.deepEqual(screen.getAllByRole("tab").map((t) => [t.tabIndex, t.getAttribute("aria-selected")]), [[0, "false"], [-1, "false"], [-1, "false"]]);
  } finally {
    cleanup();
  }
});

test("TabList: mũi tên phải/trái đổi thẻ, đưa focus theo và xoay vòng", async () => {
  const user = userEvent.setup();
  try {
    render(<Bo />);
    await act(async () => { screen.getByRole("tab", { name: "Buổi học" }).focus(); });
    await user.keyboard("{ArrowRight}");
    assert.equal(document.activeElement, screen.getByRole("tab", { name: "Nhân sự" }));
    assert.equal(screen.getByRole("tab", { name: "Nhân sự" }).getAttribute("aria-selected"), "true");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    assert.equal(document.activeElement, screen.getByRole("tab", { name: "Buổi học" }), "từ thẻ cuối sang phải về thẻ đầu");
    await user.keyboard("{ArrowLeft}");
    assert.equal(document.activeElement, screen.getByRole("tab", { name: "Cài đặt" }), "từ thẻ đầu sang trái về thẻ cuối");
    assert.equal(screen.getByRole("tab", { name: "Cài đặt" }).getAttribute("aria-selected"), "true");
  } finally {
    cleanup();
  }
});

test("TabList: Home về thẻ đầu, End về thẻ cuối", async () => {
  const user = userEvent.setup();
  try {
    render(<Bo dau="b" />);
    await act(async () => { screen.getByRole("tab", { name: "Nhân sự" }).focus(); });
    await user.keyboard("{End}");
    assert.equal(document.activeElement, screen.getByRole("tab", { name: "Cài đặt" }));
    assert.equal(screen.getByRole("tab", { name: "Cài đặt" }).getAttribute("aria-selected"), "true");
    await user.keyboard("{Home}");
    assert.equal(document.activeElement, screen.getByRole("tab", { name: "Buổi học" }));
    assert.equal(screen.getByRole("tab", { name: "Buổi học" }).getAttribute("aria-selected"), "true");
  } finally {
    cleanup();
  }
});

test("TabList: phím khác không đổi thẻ", async () => {
  const user = userEvent.setup();
  try {
    render(<Bo />);
    await act(async () => { screen.getByRole("tab", { name: "Buổi học" }).focus(); });
    await user.keyboard("{ArrowDown}x");
    assert.equal(screen.getByRole("tab", { name: "Buổi học" }).getAttribute("aria-selected"), "true");
  } finally {
    cleanup();
  }
});

test("TabList shared: mọi thẻ cùng aria-controls một panel, panel lấy tên từ thẻ đang chọn và đổi theo", async () => {
  const user = userEvent.setup();
  try {
    render(<Bo shared />);
    const panel = screen.getByRole("tabpanel");
    for (const t of screen.getAllByRole("tab")) assert.equal(t.getAttribute("aria-controls"), panel.id);
    assert.equal(panel.getAttribute("aria-labelledby"), tabId("t", "a"));
    await user.click(screen.getByRole("tab", { name: "Cài đặt" }));
    assert.equal(screen.getByRole("tabpanel").getAttribute("aria-labelledby"), tabId("t", "c"));
    assert.equal(screen.getByRole("tabpanel").textContent, "Nội dung c");
  } finally {
    cleanup();
  }
});

test("TabPanel: ariaLabel thay aria-labelledby cho thẻ không nằm trong hàng", () => {
  try {
    render(<TabPanel baseId="t" tabKey="z" ariaLabel="Chứng nhận" hidden>x</TabPanel>);
    const panel = screen.getByRole("tabpanel", { hidden: true });
    assert.equal(panel.getAttribute("aria-label"), "Chứng nhận");
    assert.equal(panel.hasAttribute("aria-labelledby"), false);
    assert.equal(panel.hidden, true);
  } finally {
    cleanup();
  }
});

test("TabPanel active=false: khối thường, không role/id/aria (không có TabList đi kèm)", () => {
  try {
    const { container } = render(<TabPanel baseId="t" tabKey="1" shared active={false}><p>video</p></TabPanel>);
    assert.equal(screen.queryAllByRole("tabpanel", { hidden: true }).length, 0);
    const khoi = container.firstElementChild as HTMLElement;
    assert.equal(khoi.tagName, "DIV");
    assert.equal(khoi.hasAttribute("id"), false);
    assert.equal(khoi.hasAttribute("aria-labelledby"), false);
    assert.equal(screen.getByText("video").parentElement, khoi);
  } finally {
    cleanup();
  }
});

test("Thẻ: cao ≥ 44, bo pill, đệm ngang 14, chọn = navy chữ trắng, chưa chọn = viền đậm nền surface", () => {
  try {
    render(<Bo />);
    const [chon, khong] = screen.getAllByRole("tab");
    for (const t of [chon!, khong!]) {
      for (const cls of ["min-h-11", "rounded-[var(--radius-pill)]", "px-3.5", "kieu-than-strong"]) assert.ok(t.classList.contains(cls), `thiếu ${cls}`);
    }
    for (const cls of ["border-border-brand", "bg-surface-inverse", "text-white"]) assert.ok(chon!.classList.contains(cls), `thẻ chọn thiếu ${cls}`);
    for (const cls of ["border-border-control", "bg-card"]) assert.ok(khong!.classList.contains(cls), `thẻ chưa chọn thiếu ${cls}`);
    assert.equal(tabPillClass(true).includes("bg-surface-inverse"), true);
    assert.equal(tabPillClass(false).includes("bg-surface-inverse"), false);
  } finally {
    cleanup();
  }
});
