import assert from "node:assert/strict";
import test from "node:test";
import { buildSystemPrompt } from "./prompt.js";

test("A: web, zalo và zalo_group chỉ báo thiếu tài liệu ở lần đầu trong luồng, sau khi đã tra tài liệu", () => {
  for (const channel of ["web", "zalo", "zalo_group"] as const) {
    const prompt = buildSystemPrompt(channel);
    assert.match(prompt, /Mọi câu hỏi về kiến thức, dù về nội dung khoá học hay kiến thức chung: gọi tool tra_cuu_tai_lieu/, `${channel} thiếu tra tài liệu trước`);
    assert.match(prompt, /chưa tra thì chưa được trả lời/, `${channel} thiếu cấm trả lời trước khi tra`);
    assert.match(prompt, /Nếu trong các lượt trước của cuộc trò chuyện đang có trong messages bạn đã báo câu báo thiếu tài liệu này, không lặp lại câu đó; chỉ báo ở lần đầu trong luồng/, `${channel} thiếu luật chỉ báo lần đầu`);
    assert.ok(
      prompt.indexOf("gọi tool tra_cuu_tai_lieu") < prompt.indexOf("chỉ báo ở lần đầu trong luồng"),
      `${channel} cho phép bỏ báo thiếu trước khi buộc tra tài liệu`,
    );
  }
});
