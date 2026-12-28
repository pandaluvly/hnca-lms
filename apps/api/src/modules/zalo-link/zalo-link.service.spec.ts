import { normalizeZaloPhone, ZaloLinkService } from "./zalo-link.service";
import type { StudentPhoneCandidate } from "./zalo-link.types";

/**
 * Unit test trên hàm quyết định `resolveByPhone` với repository/outbox GIẢ — cùng lý do
 * DC-zalo-T1b §Nghiệm thu dòng 3: ca "khớp nhiều người" không dựng được trên DB thật (unique
 * `020` chặn ngay ở tầng ghi), nên chỉ có test tầng NÀY mới ép được nhánh `candidates.length > 1`
 * chạy. Test DB thật (không mock) nằm ở `zalo-link-resolve.integration.spec.ts`.
 */
describe("ZaloLinkService.resolveByPhone (unit, repository/outbox giả)", () => {
  function buildService() {
    const calls: { fn: string; args: unknown[] }[] = [];
    const repo = {
      findActiveLinkByZaloUserId: jest.fn(async (...args: unknown[]): Promise<{ id: bigint; userId: bigint } | null> => {
        calls.push({ fn: "findActiveLinkByZaloUserId", args });
        return null;
      }),
      findStudentCandidatesByPhone: jest.fn(async (...args: unknown[]): Promise<StudentPhoneCandidate[]> => {
        calls.push({ fn: "findStudentCandidatesByPhone", args });
        return [{ id: 42n }];
      }),
      findActiveLinkByUserId: jest.fn(async (...args: unknown[]): Promise<{ id: bigint } | null> => {
        calls.push({ fn: "findActiveLinkByUserId", args });
        return null;
      }),
      createLink: jest.fn(async (...args: unknown[]): Promise<{ id: bigint; linkedAt: Date }> => {
        calls.push({ fn: "createLink", args });
        return { id: 7n, linkedAt: new Date("2026-09-23T10:00:00.000Z") };
      }),
      createOrRefreshPendingRequest: jest.fn(async (...args: unknown[]): Promise<{ id: bigint }> => {
        calls.push({ fn: "createOrRefreshPendingRequest", args });
        return { id: 99n };
      }),
      unlinkByIdIfActive: jest.fn(async (...args: unknown[]): Promise<number> => {
        calls.push({ fn: "unlinkByIdIfActive", args });
        return 1;
      }),
    };
    const outbox = { emit: jest.fn(async () => ({ eventId: "evt-1" })) };
    const unlinkToken = {
      sign: jest.fn(() => "fake-token-payload.fake-token-sig"),
      verify: jest.fn((): { linkId: bigint } | null => ({ linkId: 7n })),
    };
    const fakeTx = { marker: "fake-tx" };
    const prisma = {
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(fakeTx)),
    };
    const config = { get: jest.fn(() => "https://app.hungnghiepcungai.com") };
    const service = new ZaloLinkService(prisma as never, repo as never, outbox as never, unlinkToken as never, config as never);
    return { service, repo, outbox, unlinkToken, prisma, calls, fakeTx, config };
  }

  it("zaloUserId đã có liên kết hoạt động ⇒ already_linked, không tra SĐT", async () => {
    const { service, repo } = buildService();
    repo.findActiveLinkByZaloUserId.mockResolvedValueOnce({ id: 1n, userId: 5n });

    const result = await service.resolveByPhone("zalo-1", "0912345678", "Nguyễn Văn A");

    expect(result).toEqual({ status: "already_linked" });
    expect(repo.findStudentCandidatesByPhone).not.toHaveBeenCalled();
    expect(repo.createLink).not.toHaveBeenCalled();
  });

  it("0 ứng viên ⇒ pending/no_match, không ghi zalo_links", async () => {
    const { service, repo } = buildService();
    repo.findStudentCandidatesByPhone.mockResolvedValueOnce([]);

    const result = await service.resolveByPhone("zalo-1", "0900000000", "Ai đó");

    expect(result).toEqual({ status: "pending", reason: "no_match", requestId: 99n });
    expect(repo.createLink).not.toHaveBeenCalled();
    expect(repo.createOrRefreshPendingRequest).toHaveBeenCalledWith(
      { zaloUserId: "zalo-1", sdtKhai: "0900000000" },
      { tx: expect.anything() },
    );
  });

  /**
   * §Nghiệm thu dòng 3 — mutation "LIMIT 1 lấy người đầu" sẽ làm nhánh này KHÔNG BAO GIỜ chạy
   * (repo trả về đúng 1 ứng viên thay vì 2), nên test đỏ đúng chỗ cần: mất khả năng ghép nhầm.
   */
  it("2 ứng viên ⇒ pending/multiple_match, không ghi zalo_links", async () => {
    const { service, repo } = buildService();
    repo.findStudentCandidatesByPhone.mockResolvedValueOnce([{ id: 1n }, { id: 2n }]);

    const result = await service.resolveByPhone("zalo-1", "0912345678", "Ai đó");

    expect(result).toEqual({ status: "pending", reason: "multiple_match", requestId: 99n });
    expect(repo.createLink).not.toHaveBeenCalled();
  });

  it("ứng viên đã có Zalo khác đang hoạt động ⇒ pending/already_linked_other", async () => {
    const { service, repo } = buildService();
    repo.findActiveLinkByUserId.mockResolvedValueOnce({ id: 5n });

    const result = await service.resolveByPhone("zalo-1", "0912345678", "Ai đó");

    expect(result).toEqual({ status: "pending", reason: "already_linked_other", requestId: 99n });
    expect(repo.createLink).not.toHaveBeenCalled();
  });

  it("khớp đúng một, chưa liên kết ⇒ ghép + emit zalo.link.created cùng transaction", async () => {
    const { service, repo, outbox, fakeTx } = buildService();

    const result = await service.resolveByPhone("zalo-1", "0912345678", "Nguyễn Văn A", "cid-1");

    expect(result).toEqual({ status: "linked", linkId: 7n, userId: 42n });
    expect(repo.createLink).toHaveBeenCalledWith(
      { userId: 42n, zaloUserId: "zalo-1", linkedVia: "auto_phone" },
      { tx: fakeTx },
    );
    expect(outbox.emit).toHaveBeenCalledWith(fakeTx, {
      eventType: "zalo.link.created",
      aggregateId: 7n,
      payload: {
        link_id: "7",
        user_id: "42",
        zalo_display_name: "Nguyễn Văn A",
        linked_via: "auto_phone",
        unlink_url: "https://app.hungnghiepcungai.com/huy-lien-ket-zalo?t=fake-token-payload.fake-token-sig",
        linked_at: "2026-09-23T10:00:00.000Z",
      },
      correlationId: "cid-1",
    });
  });

  /**
   * `unlink_url` là lớp bảo vệ duy nhất (DR §4 mục 7). `HNCA_WEB_BASE_URL` giờ bắt buộc trong
   * `envSchema` (app không boot được nếu thiếu — xem `env.schema.spec.ts`), nên ca "thiếu ở
   * runtime" không còn xảy ra qua đường boot bình thường; test này canh lớp phòng thủ CÒN LẠI —
   * nếu `ConfigService` ném (vd môi trường test dựng sai), transaction vẫn phải fail loud thay vì
   * âm thầm ghép một liên kết không ai gỡ được.
   */
  it("ConfigService ném khi đọc HNCA_WEB_BASE_URL ⇒ ném lỗi, KHÔNG emit", async () => {
    const { service, repo, outbox, config } = buildService();
    config.get.mockImplementationOnce(() => {
      throw new Error("No value found under key HNCA_WEB_BASE_URL");
    });

    await expect(service.resolveByPhone("zalo-1", "0912345678", "A")).rejects.toThrow(
      "HNCA_WEB_BASE_URL",
    );
    expect(outbox.emit).not.toHaveBeenCalled();
    expect(repo.createLink).toHaveBeenCalled(); // đã INSERT trong transaction, nhưng transaction ném ⇒ Prisma tự rollback
  });

  /**
   * §Nghiệm thu "Ghép luôn có email" — mutation bỏ `outbox.emit` (không viết dòng này) sẽ làm
   * assertion `outbox.emit` ở test trên đỏ; mutation "emit ném lỗi thì vẫn coi là linked" sẽ làm
   * test NÀY đỏ (result không còn `rejects`).
   */
  it("emit ném lỗi ⇒ toàn bộ transaction lỗi, KHÔNG trả linked", async () => {
    const { service, outbox } = buildService();
    outbox.emit.mockRejectedValueOnce(new Error("outbox down"));

    await expect(service.resolveByPhone("zalo-1", "0912345678", "A")).rejects.toThrow("outbox down");
  });

  it("INSERT vi phạm unique(zalo_user_id) [race] ⇒ already_linked, KHÔNG ghi zalo_link_requests", async () => {
    const { service, repo } = buildService();
    repo.createLink.mockRejectedValueOnce({
      code: "P2010",
      meta: { code: "23505", message: "Key (zalo_user_id)=(zalo-1) already exists." },
    });

    const result = await service.resolveByPhone("zalo-1", "0912345678", "A");

    expect(result).toEqual({ status: "already_linked" });
    expect(repo.createOrRefreshPendingRequest).not.toHaveBeenCalled();
  });

  it("INSERT vi phạm unique(user_id) [race] ⇒ pending/already_linked_other, ghi request MỘT transaction MỚI", async () => {
    const { service, repo } = buildService();
    repo.createLink.mockRejectedValueOnce({
      code: "P2010",
      meta: { code: "23505", message: "Key (user_id)=(42) already exists." },
    });

    const result = await service.resolveByPhone("zalo-1", "0912345678", "A");

    expect(result).toEqual({ status: "pending", reason: "already_linked_other", requestId: 99n });
    // Gọi NGOÀI transaction đã rollback — KHÔNG kèm `{ tx }` (khác mọi lời gọi khác trong test
    // này, luôn kèm `{ tx: fakeTx }`), để repository tự mặc định `ctx.tx ?? this.prisma`.
    expect(repo.createOrRefreshPendingRequest).toHaveBeenCalledWith({
      zaloUserId: "zalo-1",
      sdtKhai: "0912345678",
    });
  });

  it("lỗi khác (không phải vi phạm unique đã biết) ⇒ ném nguyên vẹn, không nuốt thành pending", async () => {
    const { service, repo } = buildService();
    repo.createLink.mockRejectedValueOnce(new Error("connection reset"));

    await expect(service.resolveByPhone("zalo-1", "0912345678", "A")).rejects.toThrow("connection reset");
    expect(repo.createOrRefreshPendingRequest).not.toHaveBeenCalled();
  });
});

/**
 * §Nghiệm thu "Token: sai chữ ký/hết hạn/đã dùng/id khác ⇒ cùng phản hồi" — ba nhánh thất bại
 * PHẢI ném CÙNG một `HncaException` (cùng code, cùng message), không phân biệt lý do.
 */
describe("ZaloLinkService.unlinkByToken (unit, repository/token giả)", () => {
  function buildService() {
    const repo = {
      unlinkByIdIfActive: jest.fn(async (): Promise<number> => 1),
    };
    const unlinkToken = {
      verify: jest.fn((): { linkId: bigint } | null => ({ linkId: 7n })),
    };
    const service = new ZaloLinkService({} as never, repo as never, {} as never, unlinkToken as never, {} as never);
    return { service, repo, unlinkToken };
  }

  it("token hợp lệ, liên kết còn hoạt động ⇒ gỡ thành công, gọi unlinkByIdIfActive đúng linkId", async () => {
    const { service, repo, unlinkToken } = buildService();
    unlinkToken.verify.mockReturnValueOnce({ linkId: 55n });

    await expect(service.unlinkByToken("valid-token")).resolves.toBeUndefined();

    expect(repo.unlinkByIdIfActive).toHaveBeenCalledWith(55n);
  });

  it("chữ ký sai / định dạng lạ (verify trả null) ⇒ INVALID_OR_EXPIRED_TOKEN, KHÔNG gọi repo", async () => {
    const { service, repo, unlinkToken } = buildService();
    unlinkToken.verify.mockReturnValueOnce(null);

    await expect(service.unlinkByToken("bad-sig")).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
    expect(repo.unlinkByIdIfActive).not.toHaveBeenCalled();
  });

  it("token hợp lệ nhưng liên kết ĐÃ GỠ từ trước (affected=0) ⇒ CÙNG mã lỗi + message với chữ ký sai", async () => {
    const { service, repo } = buildService();
    repo.unlinkByIdIfActive.mockResolvedValueOnce(0);

    await expect(service.unlinkByToken("valid-token-but-link-already-unlinked")).rejects.toMatchObject({
      code: "INVALID_OR_EXPIRED_TOKEN",
      message: "Token không hợp lệ hoặc đã hết hạn.",
    });
  });

  it("hủy hai lần: lần 2 affected=0 ⇒ lỗi giống hệt lần đầu id lạ", async () => {
    const { service, repo } = buildService();
    repo.unlinkByIdIfActive.mockResolvedValueOnce(1); // lần 1: thành công
    await expect(service.unlinkByToken("token-1")).resolves.toBeUndefined();

    repo.unlinkByIdIfActive.mockResolvedValueOnce(0); // lần 2: đã gỡ rồi
    await expect(service.unlinkByToken("token-1")).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
  });
});

describe("ZaloLinkService — Task 3 (tự quản /me, staff /admin), unit repository/outbox giả", () => {
  function buildService() {
    const repo = {
      findActiveLinkForUser: jest.fn(
        async (): Promise<{ id: bigint; zaloUserId: string; linkedAt: Date; linkedVia: string } | null> => null,
      ),
      unlinkActiveForUser: jest.fn(async (): Promise<number> => 1),
      findRequestsByStatus: jest.fn(
        async (): Promise<Array<{ id: bigint; zaloUserId: string; sdtKhai: string; createdAt: Date }>> => [],
      ),
      resolveRequestIfPending: jest.fn(async (): Promise<{ zaloUserId: string } | null> => ({ zaloUserId: "zalo-1" })),
      isTargetStudent: jest.fn(async (): Promise<boolean> => true),
      createLink: jest.fn(async (): Promise<{ id: bigint; linkedAt: Date }> => ({
        id: 7n,
        linkedAt: new Date("2026-09-23T10:00:00.000Z"),
      })),
      unlinkByIdIfActive: jest.fn(async (): Promise<number> => 1),
    };
    const outbox = { emit: jest.fn(async () => ({ eventId: "evt-1" })) };
    const unlinkToken = { sign: jest.fn(() => "fake-token-payload.fake-token-sig") };
    const fakeTx = { marker: "fake-tx" };
    const prisma = { $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(fakeTx)) };
    const config = { get: jest.fn(() => "https://app.hungnghiepcungai.com") };
    const service = new ZaloLinkService(prisma as never, repo as never, outbox as never, unlinkToken as never, config as never);
    return { service, repo, outbox, fakeTx, config };
  }

  it("getMyActiveLink: repo trả row ⇒ map đúng field", async () => {
    const { service, repo } = buildService();
    repo.findActiveLinkForUser.mockResolvedValueOnce({
      id: 1n,
      zaloUserId: "zalo-1",
      linkedAt: new Date("2026-09-22T00:00:00Z"),
      linkedVia: "staff",
    });
    await expect(service.getMyActiveLink(42n)).resolves.toEqual({
      zaloUserId: "zalo-1",
      linkedAt: new Date("2026-09-22T00:00:00Z"),
      linkedVia: "staff",
    });
  });

  it("getMyActiveLink: chưa liên kết ⇒ null, KHÔNG phải lỗi", async () => {
    const { service } = buildService();
    await expect(service.getMyActiveLink(42n)).resolves.toBeNull();
  });

  it("unlinkSelf: affected=1 ⇒ resolve", async () => {
    const { service, repo } = buildService();
    await expect(service.unlinkSelf(42n)).resolves.toBeUndefined();
    expect(repo.unlinkActiveForUser).toHaveBeenCalledWith(42n);
  });

  it("unlinkSelf: affected=0 (không có gì để gỡ) ⇒ ZALO_LINK_NOT_FOUND", async () => {
    const { service, repo } = buildService();
    repo.unlinkActiveForUser.mockResolvedValueOnce(0);
    await expect(service.unlinkSelf(42n)).rejects.toMatchObject({ code: "ZALO_LINK_NOT_FOUND" });
  });

  it("staffApproveRequest: request KHÔNG còn pending (CAS null) ⇒ ZALO_LINK_REQUEST_NOT_PENDING, KHÔNG gọi createLink", async () => {
    const { service, repo } = buildService();
    repo.resolveRequestIfPending.mockResolvedValueOnce(null);
    await expect(service.staffApproveRequest(1n, 99n, 42n, "A")).rejects.toMatchObject({
      code: "ZALO_LINK_REQUEST_NOT_PENDING",
    });
    expect(repo.createLink).not.toHaveBeenCalled();
  });

  it("staffApproveRequest: target không phải student (id lạ hoặc sai vai) ⇒ ZALO_TARGET_NOT_STUDENT, KHÔNG gọi createLink", async () => {
    const { service, repo } = buildService();
    repo.isTargetStudent.mockResolvedValueOnce(false);
    await expect(service.staffApproveRequest(1n, 99n, 42n, "A")).rejects.toMatchObject({
      code: "ZALO_TARGET_NOT_STUDENT",
    });
    expect(repo.createLink).not.toHaveBeenCalled();
    expect(repo.resolveRequestIfPending).toHaveBeenCalled(); // CAS vẫn chạy — rollback đưa request về lại pending qua transaction
  });

  it("staffApproveRequest: thành công ⇒ CAS request trước, createLink linked_via='staff', emit zalo.link.created", async () => {
    const { service, repo, outbox, fakeTx } = buildService();
    repo.resolveRequestIfPending.mockResolvedValueOnce({ zaloUserId: "zalo-1" });

    const result = await service.staffApproveRequest(1n, 99n, 42n, "Nguyễn Văn A", "cid-1");

    expect(result).toEqual({ linkId: 7n });
    expect(repo.resolveRequestIfPending).toHaveBeenCalledWith(1n, "approved", 99n, { tx: fakeTx });
    expect(repo.createLink).toHaveBeenCalledWith({ userId: 42n, zaloUserId: "zalo-1", linkedVia: "staff" }, { tx: fakeTx });
    expect(outbox.emit).toHaveBeenCalledWith(fakeTx, {
      eventType: "zalo.link.created",
      aggregateId: 7n,
      payload: {
        link_id: "7",
        user_id: "42",
        zalo_display_name: "Nguyễn Văn A",
        linked_via: "staff",
        unlink_url: "https://app.hungnghiepcungai.com/huy-lien-ket-zalo?t=fake-token-payload.fake-token-sig",
        linked_at: "2026-09-23T10:00:00.000Z",
      },
      correlationId: "cid-1",
    });
  });

  it("staffApproveRequest: createLink vi phạm unique (target đã có Zalo khác / race) ⇒ ZALO_ALREADY_LINKED", async () => {
    const { service, repo } = buildService();
    repo.createLink.mockRejectedValueOnce({
      code: "P2010",
      meta: { code: "23505", message: "Key (user_id)=(42) already exists." },
    });
    await expect(service.staffApproveRequest(1n, 99n, 42n, "A")).rejects.toMatchObject({ code: "ZALO_ALREADY_LINKED" });
  });

  it("staffApproveRequest: lỗi khác (không phải unique) ⇒ ném nguyên vẹn, không nuốt", async () => {
    const { service, repo } = buildService();
    repo.createLink.mockRejectedValueOnce(new Error("connection reset"));
    await expect(service.staffApproveRequest(1n, 99n, 42n, "A")).rejects.toThrow("connection reset");
  });

  it("staffRejectRequest: CAS null (đã resolved) ⇒ ZALO_LINK_REQUEST_NOT_PENDING", async () => {
    const { service, repo } = buildService();
    repo.resolveRequestIfPending.mockResolvedValueOnce(null);
    await expect(service.staffRejectRequest(1n, 99n)).rejects.toMatchObject({ code: "ZALO_LINK_REQUEST_NOT_PENDING" });
  });

  it("staffRejectRequest: thành công ⇒ resolve, gọi CAS đúng status 'rejected'", async () => {
    const { service, repo } = buildService();
    await expect(service.staffRejectRequest(1n, 99n)).resolves.toBeUndefined();
    expect(repo.resolveRequestIfPending).toHaveBeenCalledWith(1n, "rejected", 99n);
  });

  it("staffUnlinkById: affected=0 ⇒ ZALO_LINK_NOT_FOUND", async () => {
    const { service, repo } = buildService();
    repo.unlinkByIdIfActive.mockResolvedValueOnce(0);
    await expect(service.staffUnlinkById(5n)).rejects.toMatchObject({ code: "ZALO_LINK_NOT_FOUND" });
  });

  it("staffUnlinkById: affected=1 ⇒ resolve", async () => {
    const { service } = buildService();
    await expect(service.staffUnlinkById(5n)).resolves.toBeUndefined();
  });

  it("listRequestsByStatus: forward thẳng xuống repository", async () => {
    const { service, repo } = buildService();
    repo.findRequestsByStatus.mockResolvedValueOnce([
      { id: 1n, zaloUserId: "zalo-1", sdtKhai: "0912345678", createdAt: new Date("2026-09-22T00:00:00Z") },
    ]);
    await expect(service.listRequestsByStatus("pending")).resolves.toEqual([
      { id: 1n, zaloUserId: "zalo-1", sdtKhai: "0912345678", createdAt: new Date("2026-09-22T00:00:00Z") },
    ]);
    expect(repo.findRequestsByStatus).toHaveBeenCalledWith("pending");
  });
});

describe("normalizeZaloPhone", () => {
  it.each([
    ["0901234567", "0901234567"],
    ["090 123.4567", "0901234567"],
    ["090-123-4567", "0901234567"],
    ["+84901234567", "0901234567"],
    ["84 901 234 567", "0901234567"],
    ["0084901234567", "0901234567"],
    ["+00 84 901 234 567", "0901234567"],
    ["02838123456", "02838123456"],
  ])("accepts %s", (raw, expected) => {
    expect(normalizeZaloPhone(raw)).toBe(expected);
  });

  it.each(["", "abc", "12345", "901234567", "0901", "+84 12", "090123456789"])("rejects %s", (raw) => {
    expect(normalizeZaloPhone(raw)).toBeNull();
  });
});
