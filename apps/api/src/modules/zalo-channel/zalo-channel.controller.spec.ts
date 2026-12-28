import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AssistantService } from "../assistant/assistant.service";
import type { UsersService } from "../users/users.service";
import type { ZaloLinkService } from "../zalo-link/zalo-link.service";
import { ZaloChannelController } from "./zalo-channel.controller";

function controller(resolveZaloActor: jest.Mock, sendMessage = jest.fn().mockResolvedValue({ reply: "ok", proposedAction: null })) {
  return { controller: new ZaloChannelController({ resolveZaloActor, isActiveZaloStaffGroup: jest.fn().mockResolvedValue(false), quyenHoiBeThong: jest.fn().mockResolvedValue("duoc_hoi") } as unknown as UsersService, { sendMessage } as unknown as AssistantService, {} as unknown as ZaloLinkService), sendMessage };
}

describe("ZaloChannelController", () => {
  it("uses only server-resolved active student identity and zalo channel", async () => {
    const resolveZaloActor = jest.fn().mockResolvedValue({ status: "ok", actor: { userId: "42", roles: ["student"] } });
    const { controller: subject, sendMessage } = controller(resolveZaloActor);
    await expect(subject.sendMessage({ zalo_user_id: "zalo-b", message: "hỏi" })).resolves.toEqual({ success: true, data: { reply: "ok", proposed_action: null } });
    expect(sendMessage).toHaveBeenCalledWith(42n, "hỏi", "zalo");
  });

  it.each([
    { status: "not_linked" },
  ])("returns identical ZALO_NOT_LINKED for ineligible result %#", async (resolved) => {
    const { controller: subject, sendMessage } = controller(jest.fn().mockResolvedValue(resolved));
    await expect(subject.sendMessage({ zalo_user_id: "x", message: "hỏi" })).rejects.toMatchObject({ code: "ZALO_NOT_LINKED" } as Partial<HncaException>);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("checks the group mapping before actor/model and binds the cohort only from that mapping", async () => {
    const findZaloGroupCohort = jest.fn().mockResolvedValue(9n);
    const resolveZaloGroupActor = jest.fn().mockResolvedValue({ status: "ok", actor: { userId: "42", roles: ["trainer"] } });
    const sendMessage = jest.fn().mockResolvedValue({ reply: "ok", proposedAction: null });
    const subject = new ZaloChannelController(
      { findZaloGroupCohort, isActiveZaloStaffGroup: jest.fn().mockResolvedValue(false), resolveZaloGroupActor } as unknown as UsersService,
      { sendMessage } as unknown as AssistantService,
      {} as unknown as ZaloLinkService,
    );

    await expect(subject.sendGroupMessage({ zalo_user_id: "u", zalo_chat_id: "group", message: "hỏi" })).resolves.toEqual({
      success: true, data: { reply: "ok", proposed_action: null },
    });
    expect(resolveZaloGroupActor).toHaveBeenCalledWith("u", 9n);
    expect(sendMessage).toHaveBeenCalledWith(42n, "hỏi", "zalo_group", expect.any(Date), 9n, undefined);
  });

  it("unassigned group is denied before model resolution", async () => {
    const findZaloGroupCohort = jest.fn().mockResolvedValue(null);
    const resolveZaloGroupActor = jest.fn();
    const sendMessage = jest.fn();
    const subject = new ZaloChannelController(
      { findZaloGroupCohort, isActiveZaloStaffGroup: jest.fn().mockResolvedValue(false), resolveZaloGroupActor } as unknown as UsersService,
      { sendMessage } as unknown as AssistantService,
      {} as unknown as ZaloLinkService,
    );

    await expect(subject.sendGroupMessage({ zalo_user_id: "u", zalo_chat_id: "unassigned", message: "hỏi" })).rejects.toMatchObject({
      code: "ZALO_GROUP_NOT_ASSIGNED",
    });
    expect(resolveZaloGroupActor).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("linked non-member and stranger collapse to the same group denial", async () => {
    const findZaloGroupCohort = jest.fn().mockResolvedValue(9n);
    const resolveZaloGroupActor = jest.fn().mockResolvedValue({ status: "not_member" });
    const sendMessage = jest.fn();
    const subject = new ZaloChannelController(
      { findZaloGroupCohort, isActiveZaloStaffGroup: jest.fn().mockResolvedValue(false), resolveZaloGroupActor } as unknown as UsersService,
      { sendMessage } as unknown as AssistantService,
      {} as unknown as ZaloLinkService,
    );
    const request = { zalo_user_id: "u", zalo_chat_id: "group", message: "hỏi" };
    await expect(subject.sendGroupMessage(request)).rejects.toMatchObject({ code: "ZALO_GROUP_NOT_MEMBER" });
    await expect(subject.sendGroupMessage({ ...request, zalo_user_id: "stranger" })).rejects.toMatchObject({ code: "ZALO_GROUP_NOT_MEMBER" });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  describe("unsupportedFile", () => {
    const NOT_LINKED = "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Để liên kết, anh/chị gõ số điện thoại đã đăng ký học với HNCA, ví dụ 0901234567. Nếu anh/chị muốn gửi tệp, vui lòng gửi qua Bé Thông trên web giúp em nhé.";
    const LINKED = "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Anh/chị gõ nội dung bằng chữ, hoặc gửi tệp qua Bé Thông trên web giúp em nhé.";

    function build(hasActiveLink: jest.Mock) {
      const sendMessage = jest.fn();
      const subject = new ZaloChannelController({} as unknown as UsersService, { sendMessage } as unknown as AssistantService, { hasActiveLink } as unknown as ZaloLinkService);
      return { subject, sendMessage };
    }

    it("asks for the phone number when the zalo user has no active link", async () => {
      const hasActiveLink = jest.fn().mockResolvedValue(false);
      const { subject, sendMessage } = build(hasActiveLink);
      await expect(subject.unsupportedFile({ zalo_user_id: "z1" })).resolves.toEqual({ success: true, data: { reply: NOT_LINKED, proposed_action: null } });
      expect(hasActiveLink).toHaveBeenCalledWith("z1");
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("asks a linked user to type in words", async () => {
      const { subject, sendMessage } = build(jest.fn().mockResolvedValue(true));
      await expect(subject.unsupportedFile({ zalo_user_id: "z2" })).resolves.toEqual({ success: true, data: { reply: LINKED, proposed_action: null } });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("propagates a failed link lookup instead of answering", async () => {
      const { subject } = build(jest.fn().mockRejectedValue(new Error("db down")));
      await expect(subject.unsupportedFile({ zalo_user_id: "z3" })).rejects.toThrow("db down");
    });
  });
});
