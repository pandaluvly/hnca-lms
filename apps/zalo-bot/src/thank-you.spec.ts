import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildThankYouText } from "./copy.js";

describe("Zalo cảm ơn sau khoá", () => {
  it("dùng đúng lời cảm ơn và đường dẫn khảo sát LMS", () => {
    assert.equal(
      buildThankYouText({
        cohortCode: "CB-K02",
        cohortId: "42",
        webBaseUrl: "https://app.hnca.test///",
      }),
      "Cảm ơn các anh/chị đã học cùng lớp CB-K02. Đội ngũ rất mong nhận góp ý (khoảng 3 phút): https://app.hnca.test/lop-cua-toi/42/khao-sat",
    );
  });

  it("escape mã lớp trước khi gửi qua Zalo HTML", () => {
    assert.match(
      buildThankYouText({ cohortCode: "CB-<02&", cohortId: "42", webBaseUrl: "https://app.hnca.test" }),
      /CB-&lt;02&amp;/,
    );
  });
});
