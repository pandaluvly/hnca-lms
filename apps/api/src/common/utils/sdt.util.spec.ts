import { doiTienTo0084 } from "./sdt.util";

describe("doiTienTo0084", () => {
  it.each([
    ["0084900000880", "0900000880"],
    ["0084 900 000 880", "0900000880"],
    ["+00 84-900-000-880", "0900000880"],
  ])("đổi %s thành dạng 0 nội địa", (raw, expected) => {
    expect(doiTienTo0084(raw)).toBe(expected);
  });

  it.each([
    "0900000880",
    "+84900000880",
    "84 900 000 880",
    "00849000008801",
    "008490000088",
    "0085900000880",
    "",
  ])("giữ nguyên %s", (raw) => {
    expect(doiTienTo0084(raw)).toBe(raw);
  });
});
