import { pickVttKey } from "./transcripts.service";

describe("pickVttKey", () => {
  const both = { vttR2KeyOpenai: "o.vtt", vttR2KeyGemini: "g.vtt" };

  it("returns the preferred provider when it has a key", () => {
    expect(pickVttKey(both, "openai")).toBe("o.vtt");
    expect(pickVttKey(both, "gemini")).toBe("g.vtt");
  });

  it("falls back to the other provider when the preferred one has none", () => {
    expect(pickVttKey({ vttR2KeyOpenai: "o.vtt", vttR2KeyGemini: null }, "gemini")).toBe("o.vtt");
    expect(pickVttKey({ vttR2KeyOpenai: null, vttR2KeyGemini: "g.vtt" }, "openai")).toBe("g.vtt");
  });

  it("returns null when neither provider has a key", () => {
    expect(pickVttKey({ vttR2KeyOpenai: null, vttR2KeyGemini: null }, "openai")).toBeNull();
  });
});
