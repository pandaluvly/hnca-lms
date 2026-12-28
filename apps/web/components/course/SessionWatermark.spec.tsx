/**
 * `SessionWatermark`: chữ chìm đổi chỗ mỗi `NHIP_DOI_VI_TRI_MS` (QĐ8: ~10 s), vị trí ngẫu nhiên theo `random` tiêm
 * vào, đứng yên khi `prefers-reduced-motion`; không chặn thao tác; màu lấy từ token chứ không từ `opacity-*`.
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NHIP_DOI_VI_TRI_MS, SessionWatermark } from "./SessionWatermark.js";

/** Dãy số cho `random`: mỗi lần đổi chỗ tiêu hai số (x rồi y). Lặp vòng, nên chỉ dùng khi test chỉ soi một hai lần đổi. */
function dayRandom(...so: number[]): () => number {
  let i = 0;
  return () => so[i++ % so.length] ?? 0;
}

/** Không bao giờ trả cùng một cặp (x, y) hai lần liên tiếp: một mutant "vẫn đổi chỗ" không thể trùng vị trí cũ do tình cờ. */
function randomKhongLap(): () => number {
  let i = 0;
  return () => {
    i += 1;
    return (i * 0.0731) % 1;
  };
}

function viTri(): { top: string; left: string } {
  const el = screen.getByText("Nguyễn An · 5678");
  return { top: el.style.top, left: el.style.left };
}

function giaLapReducedMotion(reduce: boolean): () => void {
  const goc = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = goc;
  };
}

test("nhịp đổi chỗ là ~10 s: chưa đủ nhịp thì đứng yên, đủ nhịp thì sang chỗ mới", async () => {
  assert.equal(NHIP_DOI_VI_TRI_MS, 10_000);
  const khoiPhuc = giaLapReducedMotion(false);
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  try {
    render(<SessionWatermark text="Nguyễn An · 5678" random={dayRandom(0.1, 0.2, 0.7, 0.9)} />);
    assert.deepEqual(viTri(), { top: "20%", left: "10%" });

    await act(async () => mock.timers.tick(NHIP_DOI_VI_TRI_MS - 1));
    assert.deepEqual(viTri(), { top: "20%", left: "10%" }, "chưa đủ 10 s thì chưa được đổi");

    await act(async () => mock.timers.tick(1));
    assert.deepEqual(viTri(), { top: "90%", left: "70%" }, "đủ 10 s thì sang chỗ mới");
  } finally {
    mock.timers.reset();
    khoiPhuc();
    cleanup();
  }
});

test("vị trí luôn nằm trong khung ở mọi kích thước: dịch ngược đúng phần trăm của chính nó", () => {
  const khoiPhuc = giaLapReducedMotion(false);
  try {
    render(<SessionWatermark text="Nguyễn An · 5678" random={dayRandom(0.25, 0.75)} />);
    const el = screen.getByText("Nguyễn An · 5678");
    assert.equal(el.style.left, "25%");
    assert.equal(el.style.top, "75%");
    assert.equal(el.style.transform, "translate(-25%, -75%)");
  } finally {
    khoiPhuc();
    cleanup();
  }
});

test("prefers-reduced-motion: chữ vẫn hiện nhưng đứng yên", async () => {
  const khoiPhuc = giaLapReducedMotion(true);
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  try {
    render(<SessionWatermark text="Nguyễn An · 5678" random={randomKhongLap()} />);
    const truoc = viTri();
    await act(async () => mock.timers.tick(NHIP_DOI_VI_TRI_MS * 6));
    assert.deepEqual(viTri(), truoc);
    assert.equal(screen.queryAllByText("Nguyễn An · 5678").length, 1);
  } finally {
    mock.timers.reset();
    khoiPhuc();
    cleanup();
  }
});

test("không chặn thao tác, ẩn khỏi trình đọc màn hình, màu theo token (không class opacity-*)", () => {
  const khoiPhuc = giaLapReducedMotion(false);
  try {
    render(<SessionWatermark text="Nguyễn An · 5678" random={dayRandom(0.5, 0.5)} />);
    const el = screen.getByText("Nguyễn An · 5678");
    assert.equal(el.getAttribute("aria-hidden"), "true");
    assert.match(el.className, /pointer-events-none/);
    assert.match(el.className, /--watermark-ink/);
    assert.match(el.className, /--watermark-shade/);
    assert.equal(/(^|\s)opacity-/.test(el.className), false);
  } finally {
    khoiPhuc();
    cleanup();
  }
});
