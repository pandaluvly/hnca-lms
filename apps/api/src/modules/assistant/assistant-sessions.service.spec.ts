import { Logger } from "@nestjs/common";
import { AssistantSessionsService } from "./assistant-sessions.service";
import type { AssistantTurnsRepository } from "./assistant-turns.repository";
import type { R2Client } from "../storage/r2.client";

describe("AssistantSessionsService attachment cleanup", () => {
  afterEach(() => jest.restoreAllMocks());

  it("R2 thất bại chỉ log enum reason, session DB vẫn được coi là đã xoá", async () => {
    const turns = {
      deletePrivateSession: jest.fn().mockResolvedValue(["tro-ly/1/s/a.png"]),
    } as unknown as AssistantTurnsRepository;
    const r2 = { deleteAssistantAttachmentObjects: jest.fn().mockRejectedValue(new Error("sensitive upstream detail")) };
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation();
    const service = new AssistantSessionsService(turns, r2 as unknown as R2Client);

    await expect(service.removeSession(1n, "00000000-0000-4000-8000-000000000001")).resolves.toBeUndefined();

    expect(r2.deleteAssistantAttachmentObjects).toHaveBeenCalledWith(["tro-ly/1/s/a.png"]);
    expect(error).toHaveBeenCalledWith({ reason: "ASSISTANT_SESSION_ATTACHMENT_DELETE_FAILED" });
    expect(JSON.stringify(error.mock.calls)).not.toContain("sensitive upstream detail");
  });

  it("chỉ gỡ outbox key R2 đã xác nhận xoá", async () => {
    const turns = {
      deletePrivateSession: jest.fn().mockResolvedValue(["tro-ly/1/s/ok.png", "tro-ly/1/s/retry.png"]),
      removeAttachmentDeleteOutboxKeys: jest.fn().mockResolvedValue(undefined),
    } as unknown as AssistantTurnsRepository;
    const r2 = {
      deleteAssistantAttachmentObjects: jest.fn().mockResolvedValue(["tro-ly/1/s/ok.png"]),
    };
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation();
    const service = new AssistantSessionsService(turns, r2 as unknown as R2Client);

    await expect(service.removeSession(1n, "00000000-0000-4000-8000-000000000002")).resolves.toBeUndefined();

    expect(turns.removeAttachmentDeleteOutboxKeys).toHaveBeenCalledWith(["tro-ly/1/s/ok.png"]);
    expect(error).toHaveBeenCalledWith({ reason: "ASSISTANT_SESSION_ATTACHMENT_DELETE_INCOMPLETE" });
  });

  it("trả URL presigned 15 phút cho tệp của lượt học viên", async () => {
    const at = new Date("2026-09-28T16:00:00.000Z");
    const turns = {
      findPrivateSessionTurns: jest.fn().mockResolvedValue([
        { vai: "hoc_vien", noiDung: "xem giúp", kenh: "web", tepKey: "tro-ly/1/s/a.png", tepMime: "image/png", tepTen: "a.png", createdAt: at },
        { vai: "be_thong", noiDung: "được", kenh: "web", tepKey: null, tepMime: null, tepTen: null, createdAt: at },
      ]),
    } as unknown as AssistantTurnsRepository;
    const r2 = { createPresignedGetUrl: jest.fn().mockResolvedValue("https://r2.test/signed") };
    const service = new AssistantSessionsService(turns, r2 as unknown as R2Client);

    const result = await service.getSession(1n, "00000000-0000-4000-8000-000000000003", at);

    expect(r2.createPresignedGetUrl).toHaveBeenCalledWith({ storageKey: "tro-ly/1/s/a.png", expiresInSeconds: 900 });
    expect(result.turns[0]).toMatchObject({ tep: { ten: "a.png", mime: "image/png", url: "https://r2.test/signed", expires_at: "2026-09-28T16:15:00.000Z" } });
    expect(result.turns[1]).not.toHaveProperty("tep");
  });
});
