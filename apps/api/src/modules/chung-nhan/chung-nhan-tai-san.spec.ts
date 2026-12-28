import { Logger } from "@nestjs/common";
import type { R2Client } from "../storage/r2.client";
import {
  CHUNG_NHAN_TAI_SAN_MANIFEST,
  CHUNG_NHAN_TAI_SAN_PREFIX,
  ChungNhanTaiSanService,
  parseTaiSanManifest,
  taiSanMau,
} from "./chung-nhan-tai-san";

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const NEN = Buffer.from("nen-that");
const CHU_KY = Buffer.from("chu-ky-12");

/** R2 giả: chỉ có các object được truyền vào; mọi khoá khác là "không tồn tại". */
function r2With(objects: Record<string, Uint8Array>) {
  const getObjectOrNull = jest.fn(async (key: string) => objects[key] ?? null);
  return { client: { getObjectOrNull } as unknown as R2Client, getObjectOrNull };
}

const MANIFEST = { nen: "nen.jpg", chu_ky: { "12": { ho_ten: "Nguyễn Văn A", file: "chu-ky/12.png" } } };

describe("ChungNhanTaiSanService.load", () => {
  afterEach(() => jest.restoreAllMocks());

  it("R2 không có tai-san.json ⇒ nền mẫu của repo, không chữ ký, có cảnh báo", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { client } = r2With({});
    const taiSan = await new ChungNhanTaiSanService(client).load();
    expect(Buffer.from(taiSan.nen).equals(Buffer.from(taiSanMau().nen))).toBe(true);
    expect(taiSan.chuKy.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("có tai-san.json ⇒ nền và chữ ký đọc từ vùng tài sản trên R2", async () => {
    const { client, getObjectOrNull } = r2With({
      [CHUNG_NHAN_TAI_SAN_MANIFEST]: json(MANIFEST),
      [`${CHUNG_NHAN_TAI_SAN_PREFIX}nen.jpg`]: NEN,
      [`${CHUNG_NHAN_TAI_SAN_PREFIX}chu-ky/12.png`]: CHU_KY,
    });
    const taiSan = await new ChungNhanTaiSanService(client).load();
    expect(Buffer.from(taiSan.nen).toString()).toBe("nen-that");
    expect([...taiSan.chuKy.keys()]).toEqual(["12"]);
    expect(taiSan.chuKy.get("12")?.ho_ten).toBe("Nguyễn Văn A");
    expect(Buffer.from(taiSan.chuKy.get("12")!.png).toString()).toBe("chu-ky-12");
    expect(getObjectOrNull.mock.calls.map(([key]) => key)).toEqual([
      "chung-nhan/tai-san/tai-san.json",
      "chung-nhan/tai-san/nen.jpg",
      "chung-nhan/tai-san/chu-ky/12.png",
    ]);
  });

  it.each([
    ["thiếu file nền", { [`${CHUNG_NHAN_TAI_SAN_PREFIX}chu-ky/12.png`]: CHU_KY }, "nen.jpg"],
    ["thiếu file chữ ký", { [`${CHUNG_NHAN_TAI_SAN_PREFIX}nen.jpg`]: NEN }, "chu-ky/12.png"],
  ])("có tai-san.json mà %s ⇒ ném lỗi, không rơi về tài sản mẫu", async (_name, files, missing) => {
    const { client } = r2With({ [CHUNG_NHAN_TAI_SAN_MANIFEST]: json(MANIFEST), ...files });
    await expect(new ChungNhanTaiSanService(client).load()).rejects.toThrow(missing);
  });

  it("lỗi R2 khác 'không tồn tại' ⇒ ném nguyên vẹn, không rơi về tài sản mẫu", async () => {
    const getObjectOrNull = jest.fn(async () => {
      throw new Error("R2 timeout");
    });
    const service = new ChungNhanTaiSanService({ getObjectOrNull } as unknown as R2Client);
    await expect(service.load()).rejects.toThrow("R2 timeout");
  });
});

describe("parseTaiSanManifest", () => {
  it("nhận manifest đúng dạng", () => {
    expect(parseTaiSanManifest(json(MANIFEST))).toEqual(MANIFEST);
  });

  it.each([
    ["không phải JSON", Buffer.from("{"), "không phải JSON"],
    ["nền không phải JPEG", json({ ...MANIFEST, nen: "nen.png" }), "nen"],
    ["nền ra ngoài vùng tài sản", json({ ...MANIFEST, nen: "../nen.jpg" }), "nen"],
    ["đường dẫn tuyệt đối", json({ ...MANIFEST, nen: "/nen.jpg" }), "nen"],
    ["khoá không phải id", json({ ...MANIFEST, chu_ky: { abc: MANIFEST.chu_ky["12"] } }), "chu_ky"],
    ["chữ ký không phải PNG", json({ ...MANIFEST, chu_ky: { "12": { ho_ten: "A", file: "chu-ky/12.jpg" } } }), "chu_ky.12.file"],
    ["họ tên rỗng", json({ ...MANIFEST, chu_ky: { "12": { ho_ten: "  ", file: "chu-ky/12.png" } } }), "chu_ky.12.ho_ten"],
  ])("%s ⇒ ném lỗi nêu trường sai", (_name, bytes, field) => {
    expect(() => parseTaiSanManifest(bytes)).toThrow(field);
  });
});
