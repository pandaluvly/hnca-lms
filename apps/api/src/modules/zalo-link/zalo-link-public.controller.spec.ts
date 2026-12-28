import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZaloLinkPublicController } from "./zalo-link-public.controller";
import type { ZaloLinkService } from "./zalo-link.service";

describe("ZaloLinkPublicController.unlinkByToken", () => {
  function buildController(service: Partial<ZaloLinkService>) {
    return new ZaloLinkPublicController(service as ZaloLinkService);
  }

  it("token hợp lệ ⇒ 200, { unlinked: true }, gọi service với đúng token", async () => {
    const unlinkByToken = jest.fn(async () => undefined);
    const controller = buildController({ unlinkByToken });

    const result = await controller.unlinkByToken({ token: "abc.def" });

    expect(result).toEqual({ success: true, data: { unlinked: true } });
    expect(unlinkByToken).toHaveBeenCalledWith("abc.def");
  });

  it("service ném INVALID_OR_EXPIRED_TOKEN ⇒ controller không nuốt, ném nguyên vẹn", async () => {
    const unlinkByToken = jest.fn(async () => {
      throw new HncaException({ code: "INVALID_OR_EXPIRED_TOKEN", message: "Token không hợp lệ hoặc đã hết hạn." });
    });
    const controller = buildController({ unlinkByToken });

    await expect(controller.unlinkByToken({ token: "bad-token" })).rejects.toMatchObject({
      code: "INVALID_OR_EXPIRED_TOKEN",
    });
  });
});
