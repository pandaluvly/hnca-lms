import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { buildAssistantErrorCopy, HNCA_HOTLINE } from "@hnca/assistant/copy";
import { allFixedCopy, BOT_INTRODUCTION, buildLinkResultReply, buildPhoneQuestion, ERROR_COPY } from "./copy.js";
import { buildPrivacyNotice } from "./privacy-notice.js";

const FORBIDDEN_WORDS = /(^|[^\p{L}])(bạn|mình|tôi)(?![\p{L}])/iu;
const FORBIDDEN_VOICE_WORDS = /(^|[^\p{L}])(bạn|mình|tôi|mentor)(?![\p{L}])/iu;

describe("Bé Thông voice in every fixed sentence", () => {
  it("no fixed sentence contains 'Bạn', 'bạn', 'mình' or 'tôi'", () => {
    const sentences = [...allFixedCopy(), buildPrivacyNotice(), buildPrivacyNotice("Khang")];
    assert.ok(sentences.length >= 14, "the sweep must actually cover the copy");
    for (const sentence of sentences) {
      assert.doesNotMatch(sentence, FORBIDDEN_WORDS, `forbidden word in: ${sentence}`);
    }
  });

  it("the sweep regex rejects each forbidden word", () => {
    for (const bad of ["Bạn chưa", "xin chào bạn", "nhắn cho mình nhé", "tôi sẽ", "Mình ở đây"]) {
      assert.match(bad, FORBIDDEN_WORDS);
    }
    assert.doesNotMatch("anh/chị Tôn Nữ Minh, tối nay", FORBIDDEN_WORDS);
  });

  it("voice scan covers web assistant components, shared copy, and Zalo fixed copy", () => {
    const sharedCopy = [
      "ASSISTANT_USER_DAILY_LIMIT",
      "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED",
      "ASSISTANT_STEP_LIMIT",
      "ASSISTANT_UPSTREAM_ERROR",
    ].map((code) => buildAssistantErrorCopy(code as Parameters<typeof buildAssistantErrorCopy>[0], "anh Khang"));
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const webAssistantRoot = resolve(root, "apps/web/components/assistant");
    const webAssistantSources = readdirSync(webAssistantRoot, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(?:ts|tsx)$/.test(file) && !/\.spec\.(?:ts|tsx)$/.test(file))
      .map((file) => readFileSync(join(webAssistantRoot, file), "utf8"));
    const fixedCopy = [...allFixedCopy(), buildPrivacyNotice(), ...sharedCopy, ...webAssistantSources];
    for (const text of fixedCopy) assert.doesNotMatch(text, FORBIDDEN_VOICE_WORDS, `forbidden voice word in: ${text}`);
  });

  it("the introduction sentence appears in the phone question and the privacy notice", () => {
    assert.equal(BOT_INTRODUCTION, "Em là Bé Thông, trợ lý đến từ Hưng Nghiệp Cùng AI");
    assert.ok(buildPhoneQuestion("Khang").includes(BOT_INTRODUCTION));
    assert.ok(buildPrivacyNotice("Khang").includes(BOT_INTRODUCTION));
  });

  it("the phone question says why the number is needed and that questions wait for the link", () => {
    const question = buildPhoneQuestion("Khang");
    assert.match(question, /^Chào anh\/chị Khang 👋/);
    assert.match(question, /số điện thoại đã đăng ký/);
    assert.match(question, /chưa trả lời câu hỏi được/);
  });

  it("the display name is HTML-escaped in every sentence that carries it", () => {
    for (const text of [buildPhoneQuestion("<b>Ku&Tí</b>"), buildLinkResultReply("linked", "<b>Ku&Tí</b>")]) {
      assert.match(text, /&lt;b&gt;Ku&amp;Tí&lt;\/b&gt;/);
      assert.doesNotMatch(text, /<b>/);
    }
  });

  it("each link result maps to its exact sentence", () => {
    assert.equal(
      buildLinkResultReply("linked"),
      "Em đã liên kết Zalo này với tài khoản học viên của anh/chị. Em đã gửi email xác nhận tới chính chủ tài khoản. Từ giờ anh/chị hỏi em được rồi ạ.",
    );
    assert.equal(
      buildLinkResultReply("linked", "Tên Zalo", "chị Lan"),
      "Em đã liên kết Zalo này với tài khoản học viên của chị Lan. Em đã gửi email xác nhận tới chính chủ tài khoản. Từ giờ chị Lan hỏi em được rồi ạ.",
    );
    assert.equal(
      buildLinkResultReply("pending", "<b>&"),
      "Em chưa liên kết được ngay, anh/chị &lt;b&gt;&amp;. Đội ngũ giảng viên HNCA sẽ kiểm tra và liên kết giúp anh/chị &lt;b&gt;&amp;. Khi liên kết xong, anh/chị &lt;b&gt;&amp; hỏi em được ngay ạ.",
    );
    assert.equal(
      buildLinkResultReply("invalid_phone", "<b>&"),
      "Em chưa đọc được số này, anh/chị &lt;b&gt;&amp;. Anh/chị &lt;b&gt;&amp; vui lòng gửi lại đúng số điện thoại đã đăng ký học với HNCA, chỉ gồm chữ số nhé.",
    );
  });

  it("ineligible has its exact sentence, uses the one hotline constant, and carries no name or account detail", () => {
    assert.equal(HNCA_HOTLINE, "0900 000 000");
    assert.equal(
      buildLinkResultReply("ineligible"),
      "Zalo này đã gắn với một tài khoản học viên hiện chưa dùng được. Anh/chị vui lòng gọi hotline HNCA 0900 000 000 để được hỗ trợ nhé ạ.",
    );
    assert.equal(buildLinkResultReply("ineligible", "Khang"), buildLinkResultReply("ineligible"), "no name in this reply");
    assert.notEqual(buildLinkResultReply("ineligible"), buildLinkResultReply("linked"));
    assert.doesNotMatch(buildLinkResultReply("ineligible"), /email|liên kết được|hỏi em được/i);
  });

  it("the pending sentence never says why", () => {
    assert.doesNotMatch(buildLinkResultReply("pending"), /không tìm thấy|không khớp|đã liên kết với|nhiều tài khoản/i);
  });

  it("ERROR_COPY is fully covered by allFixedCopy", () => {
    for (const sentence of Object.values(ERROR_COPY)) assert.ok(allFixedCopy().includes(sentence));
  });
});
