import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deriveTenGoi } from "@hnca/assistant/copy";
import { cachGoiTuMe, cachGoiVietHoaTuMe, danhXungTuMe, danhXungVietHoaTuMe } from "./cach-goi.js";

test("cách gọi web lấy chữ cuối của họ tên và chỉ dùng danh_xung người học tự chọn", () => {
  assert.equal(deriveTenGoi("Nguyễn Văn Khang"), "Khang");
  assert.equal(cachGoiTuMe({ ho_ten: "Nguyễn Văn Khang", danh_xung: "anh" } as never), "anh Khang");
  assert.equal(cachGoiVietHoaTuMe({ ho_ten: "Trần Thị Lan", danh_xung: "chi" } as never), "Chị Lan");
  assert.equal(cachGoiVietHoaTuMe({ ho_ten: "Nguyễn Văn Khang", danh_xung: null } as never), "Anh/chị Khang");
});

test("lời chào trang lớp dùng cùng cách gọi, không hiển thị họ tên đầy đủ", () => {
  const source = readFileSync(new URL("../app/(shell)/lop-cua-toi/[cohortId]/page.tsx", import.meta.url), "utf8");
  assert.match(source, /greeting=\{`Chào \$\{cachGoiTuMe\(me\)\}`\}/);
});

test("web assistant chỉ import subpath copy an toàn cho client, không import barrel", () => {
  const files = ["AssistantEntry.tsx", "AssistantPanel.tsx", "AssistantSlot.tsx"]
    .map((file) => new URL(`../components/assistant/${file}`, import.meta.url));
  const sources = files.map((file) => readFileSync(file, "utf8"));
  for (const source of sources) assert.doesNotMatch(source, /from "@hnca\/assistant";/);
  assert.ok(sources.some((source) => /from "@hnca\/assistant\/copy"/.test(source)));
});

test("danh xưng không kèm tên theo danh_xung; chưa có me hoặc chưa chọn thì anh/chị", () => {
  assert.equal(danhXungTuMe({ ho_ten: "Nguyễn Văn Khang", danh_xung: "anh" } as never), "anh");
  assert.equal(danhXungTuMe({ ho_ten: "Trần Thị Lan", danh_xung: "chi" } as never), "chị");
  assert.equal(danhXungTuMe({ ho_ten: "Trần Thị Lan", danh_xung: null } as never), "anh/chị");
  assert.equal(danhXungTuMe(null), "anh/chị");
  assert.equal(danhXungVietHoaTuMe({ ho_ten: "Trần Thị Lan", danh_xung: "chi" } as never), "Chị");
  assert.equal(danhXungVietHoaTuMe(null), "Anh/chị");
});
