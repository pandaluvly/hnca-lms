/** Bé Thông ở trang lớp (390px): chip gợi ý cùng một kiểu, ô hỏi có đủ chỗ cho câu gợi ý. */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { AssistantEntry } from "./AssistantEntry.js";
import { AssistantQuickActions } from "./AssistantQuickActions.js";

test("chip mở trang và chip hỏi Bé Thông cùng một kiểu viền", () => {
  const hoi: string[] = [];
  render(
    <AssistantQuickActions
      actions={[
        { kind: "link", label: "Xem buổi tiếp theo", href: "/lop-cua-toi/12/buoi/3" },
        { kind: "ask", label: "Chuẩn bị buổi học", prompt: "Giúp em chuẩn bị buổi học" },
      ]}
      disabled={false}
      onAsk={(prompt) => hoi.push(prompt)}
    />,
  );
  const link = screen.getByRole("link", { name: "Xem buổi tiếp theo" });
  const nut = screen.getByRole("button", { name: "Chuẩn bị buổi học" });
  assert.equal(nut.className, link.className);
  assert.match(nut.className, /rounded-\[var\(--radius-pill\)\] border/);
  fireEvent.click(nut);
  assert.deepEqual(hoi, ["Giúp em chuẩn bị buổi học"]);
  cleanup();
});

test("ô hỏi Bé Thông: nút gửi là icon (không chiếm chỗ bằng chữ 'Gửi'), vẫn có tên đọc được", () => {
  render(<AssistantEntry onOpen={() => {}} onAsk={() => {}} openerRef={createRef()} quickActions={[]} />);
  const gui = screen.getByRole("button", { name: "Gửi câu hỏi" });
  assert.equal(gui.textContent, "");
  assert.ok(gui.querySelector("svg.lucide-send"));
  cleanup();
});
