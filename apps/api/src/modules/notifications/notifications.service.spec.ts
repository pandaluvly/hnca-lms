import type { PrismaTransactionClient } from "../../common/database/base.repository";
import type { NotificationsRepository } from "./notifications.repository";
import { NotificationsService } from "./notifications.service";

const TX = { marker: "tx" } as unknown as PrismaTransactionClient;

function makeRepo(
  overrides: Partial<Record<keyof NotificationsRepository, jest.Mock>> = {},
): NotificationsRepository {
  return {
    userExists: jest.fn().mockResolvedValue(true),
    findBotReminderPreferences: jest.fn().mockResolvedValue([
      { notificationType: "assignment_deadline_24h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_15m", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_24h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_2h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
    ]),
    upsertBotReminderPreference: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as NotificationsRepository;
}

describe("NotificationsService.updatePreferences", () => {
  it("API-BOT-20 happy: upserts exactly four rows, preserves sparse false, returns HH:MM", async () => {
    const existing = [
      { notificationType: "assignment_deadline_24h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_15m", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_24h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_2h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
    ];
    const repo = makeRepo({
      findBotReminderPreferences: jest
        .fn()
        .mockResolvedValueOnce(existing)
        .mockResolvedValue(existing.map((row) => ({ ...row, telegramEnabled: false }))),
    });
    const service = new NotificationsService(repo);
    const result = await service.updatePreferences(
      TX,
      42n,
      { notifyReminders: false, quietHoursEnabled: true },
      "cid-20",
    );
    expect(repo.upsertBotReminderPreference).toHaveBeenCalledTimes(4);
    expect(repo.upsertBotReminderPreference).toHaveBeenCalledWith(
      42n,
      expect.any(String),
      { telegramEnabled: false, quietHoursEnabled: true },
      { tx: TX },
    );
    expect(result).toEqual({
      success: true,
      preferences: {
        notify_reminders: false,
        timezone: "Asia/Ho_Chi_Minh",
        quiet_hours_enabled: true,
        quiet_hours_start: "22:00",
        quiet_hours_end: "07:00",
      },
    });
  });

  it("API-BOT-20 partial update violating chk_quiet_hours_differ -> VALIDATION_FAILED, no upsert", async () => {
    // existing: enabled=true, start=22:00, end=07:00 (khác nhau, hợp lệ).
    // Request CHỈ đổi quiet_hours_start = "07:00" (trùng end hiện có) —
    // enabled/end giữ nguyên từ existing (partial update) -> vi phạm
    // chk_quiet_hours_differ dù request không tự đổi enabled/end.
    const existing = [
      { notificationType: "assignment_deadline_24h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_15m", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_24h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
      { notificationType: "session_reminder_2h", telegramEnabled: true, timezone: "Asia/Ho_Chi_Minh", quietHoursEnabled: true, quietHoursStart: new Date("1970-01-01T22:00:00Z"), quietHoursEnd: new Date("1970-01-01T07:00:00Z") },
    ];
    const repo = makeRepo({ findBotReminderPreferences: jest.fn().mockResolvedValue(existing) });
    const service = new NotificationsService(repo);
    await expect(
      service.updatePreferences(TX, 42n, { quietHoursStart: "07:00" }, "cid-20-violate"),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(repo.upsertBotReminderPreference).not.toHaveBeenCalled();
  });

  it("API-BOT-20 defensive missing user -> USER_NOT_FOUND and no upsert", async () => {
    const repo = makeRepo({ userExists: jest.fn().mockResolvedValue(false) });
    const service = new NotificationsService(repo);
    await expect(service.updatePreferences(TX, 999n, {})).rejects.toMatchObject({
      code: "USER_NOT_FOUND",
    });
    expect(repo.upsertBotReminderPreference).not.toHaveBeenCalled();
  });
});
