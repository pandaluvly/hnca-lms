import type { R2Client } from "./r2.client";
import type { StorageRepository } from "./storage.repository";
import { StorageService } from "./storage.service";

const FAKE_TX = { marker: "fake-tx" } as never;

function makeRepo(
  overrides: Partial<Record<keyof StorageRepository, jest.Mock>> = {},
): StorageRepository {
  return {
    attachOneCas: jest.fn().mockResolvedValue(1),
    createUploadIntent: jest.fn().mockResolvedValue({ id: 1n }),
    isAssignmentInCohortCurriculum: jest.fn().mockResolvedValue(true),
    findUploadIntentForReplay: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as StorageRepository;
}

function makeR2Client(
  overrides: Partial<Record<keyof R2Client, jest.Mock>> = {},
): R2Client {
  return {
    createPresignedPutUrl: jest
      .fn()
      .mockResolvedValue("https://r2.example.com/presigned-put"),
    createPresignedGetUrl: jest
      .fn()
      .mockResolvedValue("https://r2.example.com/presigned-get"),
    headObject: jest
      .fn()
      .mockResolvedValue({ sizeBytes: 204800, contentType: "application/pdf" }),
    ...overrides,
  } as unknown as R2Client;
}

/**
 * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — `StorageService`
 * KHÔNG tự thêm logic gì ở `headObject` (khác `createUploadIntent`), chỉ delegate NGUYÊN VẸN cho
 * `R2Client` — đúng vai Facade thuần (§3.2). `SubmissionsService.verifyUploadedFileOnStorage` là
 * nơi diễn giải kết quả (so `expectedSizeBytes`/`expectedMime`), không phải ở đây.
 */
describe("StorageService.headObject", () => {
  it("delegate nguyên vẹn cho R2Client.headObject, trả nguyên kết quả", async () => {
    const r2Client = makeR2Client({
      headObject: jest
        .fn()
        .mockResolvedValue({ sizeBytes: 1024, contentType: "application/pdf" }),
    });
    const service = new StorageService(makeRepo(), r2Client);

    const result = await service.headObject("btvn/7/201/42/u-1.pdf");

    expect(result).toEqual({ sizeBytes: 1024, contentType: "application/pdf" });
    expect(r2Client.headObject).toHaveBeenCalledWith("btvn/7/201/42/u-1.pdf");
  });

  it("R2Client.headObject trả null (object không tồn tại) -> trả nguyên null", async () => {
    const r2Client = makeR2Client({ headObject: jest.fn().mockResolvedValue(null) });
    const service = new StorageService(makeRepo(), r2Client);

    await expect(service.headObject("btvn/7/201/42/missing.pdf")).resolves.toBeNull();
  });

  it("R2Client.headObject ném lỗi (mạng/timeout) -> propagate nguyên vẹn, KHÔNG nuốt", async () => {
    const r2Client = makeR2Client({
      headObject: jest.fn().mockRejectedValue(new Error("ETIMEDOUT")),
    });
    const service = new StorageService(makeRepo(), r2Client);

    await expect(service.headObject("btvn/7/201/42/u-1.pdf")).rejects.toThrow("ETIMEDOUT");
  });
});

describe("StorageService.attachUploadsToSubmission", () => {
  it("CAS attach từng upload một, trả attachedCount đúng số lượng", async () => {
    const repo = makeRepo();
    const service = new StorageService(repo, makeR2Client());

    const result = await service.attachUploadsToSubmission(FAKE_TX, {
      uploadIds: ["u1", "u2"],
      userId: 42n,
      submissionId: 501n,
    });

    expect(result).toEqual({ attachedCount: 2 });
    expect(repo.attachOneCas).toHaveBeenNthCalledWith(1, "u1", 42n, 501n, {
      tx: FAKE_TX,
    });
    expect(repo.attachOneCas).toHaveBeenNthCalledWith(2, "u2", 42n, 501n, {
      tx: FAKE_TX,
    });
  });

  it("upload rỗng -> không gọi repo, attachedCount=0", async () => {
    const repo = makeRepo();
    const service = new StorageService(repo, makeR2Client());

    const result = await service.attachUploadsToSubmission(FAKE_TX, {
      uploadIds: [],
      userId: 42n,
      submissionId: 501n,
    });

    expect(result).toEqual({ attachedCount: 0 });
    expect(repo.attachOneCas).not.toHaveBeenCalled();
  });

  it("CAS affected=0 (đã attach hoặc sai chủ) -> throw ATTEMPT_ALREADY_ATTACHED, fail-fast không gọi tiếp upload sau", async () => {
    const repo = makeRepo({
      attachOneCas: jest
        .fn()
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0),
    });
    const service = new StorageService(repo, makeR2Client());

    await expect(
      service.attachUploadsToSubmission(FAKE_TX, {
        uploadIds: ["u1", "u2", "u3"],
        userId: 42n,
        submissionId: 501n,
      }),
    ).rejects.toMatchObject({ code: "ATTEMPT_ALREADY_ATTACHED" });

    expect(repo.attachOneCas).toHaveBeenCalledTimes(2);
  });
});

describe("StorageService.signDownloadUrl", () => {
  it("signs private GET with caller TTL", async () => {
    const r2 = makeR2Client();
    const service = new StorageService(makeRepo(), r2);
    await expect(service.signDownloadUrl("slides/1.pdf", 900)).resolves.toBe(
      "https://r2.example.com/presigned-get",
    );
    expect(r2.createPresignedGetUrl).toHaveBeenCalledWith({
      storageKey: "slides/1.pdf",
      expiresInSeconds: 900,
    });
  });
});

describe("StorageService.createUploadIntent", () => {
  const BASE_INPUT = {
    userId: 42n,
    assignmentId: 201n,
    cohortId: 7n,
    fileName: "btvn_buoi2.pdf",
    fileSizeBytes: 1_048_576,
    mimeType: "application/pdf",
  };

  it("assignment KHÔNG thuộc curriculum của cohort -> throw NOT_ENROLLED, không gọi R2/createUploadIntent (bug thật review_diff B14 round 2)", async () => {
    const repo = makeRepo({
      isAssignmentInCohortCurriculum: jest.fn().mockResolvedValue(false),
    });
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    await expect(
      service.createUploadIntent(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });

    expect(repo.isAssignmentInCohortCurriculum).toHaveBeenCalledWith(
      BASE_INPUT.assignmentId,
      BASE_INPUT.cohortId,
      { tx: FAKE_TX },
    );
    expect(r2Client.createPresignedPutUrl).not.toHaveBeenCalled();
    expect(repo.createUploadIntent).not.toHaveBeenCalled();
  });

  it("MIME không nằm trong whitelist -> throw INVALID_MIME_TYPE, không gọi R2/repo", async () => {
    const repo = makeRepo();
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    await expect(
      service.createUploadIntent(FAKE_TX, {
        ...BASE_INPUT,
        mimeType: "video/mp4",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MIME_TYPE" });

    expect(r2Client.createPresignedPutUrl).not.toHaveBeenCalled();
    expect(repo.createUploadIntent).not.toHaveBeenCalled();
  });

  it.each([
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
    ["image/heic", "heic"],
    ["image/heif", "heif"],
  ])("ảnh %s -> cấp vé, storage key đuôi .%s và Content-Type ký đúng MIME đã xin", async (mimeType, extension) => {
    const repo = makeRepo();
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    const result = await service.createUploadIntent(FAKE_TX, {
      ...BASE_INPUT,
      fileName: `anh.${extension}`,
      mimeType,
    });

    const presignCall = (r2Client.createPresignedPutUrl as jest.Mock).mock.calls[0][0];
    expect(presignCall.storageKey).toBe(`btvn/7/201/42/${result.uploadId}.${extension}`);
    expect(presignCall.contentType).toBe(mimeType);
    expect(repo.createUploadIntent).toHaveBeenCalledTimes(1);
  });

  it("image/gif và image/svg+xml vẫn bị từ chối (whitelist chỉ mở JPG, WebP, HEIC/HEIF)", async () => {
    const service = new StorageService(makeRepo(), makeR2Client());
    for (const mimeType of ["image/gif", "image/svg+xml", "image/tiff"]) {
      await expect(service.createUploadIntent(FAKE_TX, { ...BASE_INPUT, mimeType })).rejects.toMatchObject({ code: "INVALID_MIME_TYPE" });
    }
  });

  it("file_size_bytes vượt 26214400 -> throw FILE_SIZE_EXCEEDS_LIMIT (defense-in-depth, dù Zod đã chặn ở tầng DTO)", async () => {
    const repo = makeRepo();
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    await expect(
      service.createUploadIntent(FAKE_TX, {
        ...BASE_INPUT,
        fileSizeBytes: 26214401,
      }),
    ).rejects.toMatchObject({ code: "FILE_SIZE_EXCEEDS_LIMIT" });

    expect(r2Client.createPresignedPutUrl).not.toHaveBeenCalled();
    expect(repo.createUploadIntent).not.toHaveBeenCalled();
  });

  it("hợp lệ -> sinh uploadId + storageKey đúng pattern, gọi R2 presign, ghi upload_intents trong CÙNG tx, trả max_size_bytes=26214400", async () => {
    const repo = makeRepo();
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    const before = Date.now();
    const result = await service.createUploadIntent(FAKE_TX, BASE_INPUT);

    expect(result.maxSizeBytes).toBe(26214400);
    expect(result.uploadUrl).toBe("https://r2.example.com/presigned-put");
    expect(result.uploadId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    // `result.expiresAt` = hạn CHỮ KÝ R2 (15m) trả cho client, KHÔNG phải
    // hạn DB row (2h) — xem test riêng bên dưới cho phần DB.
    expect(result.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 15 * 60 * 1000 - 1000,
    );
    expect(result.expiresAt.getTime()).toBeLessThanOrEqual(
      before + 15 * 60 * 1000 + 5000,
    );

    const presignCall = (r2Client.createPresignedPutUrl as jest.Mock).mock
      .calls[0][0];
    expect(presignCall.storageKey).toBe(
      `btvn/7/201/42/${result.uploadId}.pdf`,
    );
    expect(presignCall.contentType).toBe("application/pdf");
    expect(presignCall.expiresInSeconds).toBe(900);

    expect(repo.createUploadIntent).toHaveBeenCalledTimes(1);
    const [calledUploadId, calledStorageKey, calledInput, calledDbExpiresAt, calledCtx] =
      (repo.createUploadIntent as jest.Mock).mock.calls[0];
    expect(calledUploadId).toBe(result.uploadId);
    expect(calledStorageKey).toBe(`btvn/7/201/42/${result.uploadId}.pdf`);
    expect(calledInput).toBe(BASE_INPUT);
    expect(calledCtx).toEqual({ tx: FAKE_TX });
    // §AUTH-07: DB row phải sống 2h (7200s), KHÔNG phải 15 phút của chữ ký
    // R2 — bug thật review_diff B14 round 3 (2 hạn trước đó bị gộp làm một).
    expect(calledDbExpiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 2 * 60 * 60 * 1000 - 1000,
    );
    expect(calledDbExpiresAt.getTime()).toBeLessThanOrEqual(
      before + 2 * 60 * 60 * 1000 + 5000,
    );
    expect(calledDbExpiresAt.getTime()).not.toBe(result.expiresAt.getTime());
  });

  it("CHAOS-R2-01 (lớp UNIT, §9 SPEC-testing): R2Client.createPresignedPutUrl throw (giả lập lỗi local SDK — R2Client CHỈ ký cục bộ, không có network call thật, xem docstring hnca-exception.filter.spec.ts) -> lỗi propagate NGUYÊN VẸN lên caller, KHÔNG bị nuốt/silently-swallow, KHÔNG ghi upload_intents khi chưa có URL", async () => {
    const repo = makeRepo();
    const r2Client = makeR2Client({
      createPresignedPutUrl: jest
        .fn()
        .mockRejectedValue(
          new Error("InvalidAccessKeyId: credentials rejected by signer"),
        ),
    });
    const service = new StorageService(repo, r2Client);

    // Service KHÔNG tự bọc lỗi này thành HncaException — lỗi thô propagate
    // lên tới `HncaExceptionFilter` (bắt TẤT CẢ exception, xem
    // `hnca-exception.filter.spec.ts`), nơi mới thật sự đảm bảo response
    // cuối cùng an toàn (không leak). Test này chỉ xác nhận StorageService
    // KHÔNG nuốt lỗi (vd catch rồi return giá trị giả) và KHÔNG ghi
    // `upload_intents` khi chưa có URL hợp lệ — đúng thứ tự "presign trước,
    // ghi DB sau" đã thấy ở case "hợp lệ" phía trên.
    await expect(service.createUploadIntent(FAKE_TX, BASE_INPUT)).rejects.toThrow(
      "InvalidAccessKeyId",
    );
    expect(repo.createUploadIntent).not.toHaveBeenCalled();
  });
});

describe("StorageService.refreshPresignedReplayIfStale (SPEC-bot §AUTH-07)", () => {
  const STALE_BODY = {
    upload_id: "u-1",
    upload_url: "https://r2.example.com/stale",
    expires_at: "2020-01-01T00:00:00.000Z", // đã qua từ lâu
    max_size_bytes: 26214400,
  };

  it("body không đúng shape API-BOT-09 -> trả null, không gọi repo/R2", async () => {
    const repo = makeRepo();
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    const result = await service.refreshPresignedReplayIfStale({ orderId: 42 });

    expect(result).toBeNull();
    expect(repo.findUploadIntentForReplay).not.toHaveBeenCalled();
    expect(r2Client.createPresignedPutUrl).not.toHaveBeenCalled();
  });

  it("đúng shape nhưng expires_at CHƯA qua -> trả null (chưa cần refresh)", async () => {
    const repo = makeRepo();
    const r2Client = makeR2Client();
    const service = new StorageService(repo, r2Client);

    const result = await service.refreshPresignedReplayIfStale({
      ...STALE_BODY,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });

    expect(result).toBeNull();
    expect(repo.findUploadIntentForReplay).not.toHaveBeenCalled();
  });

  it("expires_at đã qua nhưng upload_intent không tồn tại -> trả null (fallback replay gốc)", async () => {
    const repo = makeRepo({
      findUploadIntentForReplay: jest.fn().mockResolvedValue(null),
    });
    const service = new StorageService(repo, makeR2Client());

    const result = await service.refreshPresignedReplayIfStale(STALE_BODY);

    expect(result).toBeNull();
  });

  it("expires_at đã qua, intent tồn tại nhưng status != 'pending' (đã upload/attach) -> trả null", async () => {
    const repo = makeRepo({
      findUploadIntentForReplay: jest.fn().mockResolvedValue({
        storageKey: "btvn/7/201/42/u-1.pdf",
        expectedMime: "application/pdf",
        status: "attached",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      }),
    });
    const service = new StorageService(repo, makeR2Client());

    const result = await service.refreshPresignedReplayIfStale(STALE_BODY);

    expect(result).toBeNull();
  });

  it("expires_at đã qua, intent 'pending' nhưng đã vượt hạn 2h DB -> trả null (\"nhưng intent < 2h\")", async () => {
    const repo = makeRepo({
      findUploadIntentForReplay: jest.fn().mockResolvedValue({
        storageKey: "btvn/7/201/42/u-1.pdf",
        expectedMime: "application/pdf",
        status: "pending",
        expiresAt: new Date(Date.now() - 1000), // DB row đã hết hạn 2h
      }),
    });
    const service = new StorageService(repo, makeR2Client());

    const result = await service.refreshPresignedReplayIfStale(STALE_BODY);

    expect(result).toBeNull();
  });

  it("expires_at đã qua, intent 'pending' còn trong 2h -> ký lại URL mới CÙNG upload_id, KHÔNG đổi storageKey", async () => {
    const repo = makeRepo({
      findUploadIntentForReplay: jest.fn().mockResolvedValue({
        storageKey: "btvn/7/201/42/u-1.pdf",
        expectedMime: "application/pdf",
        status: "pending",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      }),
    });
    const r2Client = makeR2Client({
      createPresignedPutUrl: jest
        .fn()
        .mockResolvedValue("https://r2.example.com/fresh"),
    });
    const service = new StorageService(repo, r2Client);

    const result = await service.refreshPresignedReplayIfStale(STALE_BODY);

    expect(result).not.toBeNull();
    expect(result?.upload_id).toBe("u-1");
    expect(result?.upload_url).toBe("https://r2.example.com/fresh");
    expect(result?.max_size_bytes).toBe(26214400);
    expect(repo.findUploadIntentForReplay).toHaveBeenCalledWith("u-1");
    expect(r2Client.createPresignedPutUrl).toHaveBeenCalledWith({
      storageKey: "btvn/7/201/42/u-1.pdf",
      contentType: "application/pdf",
      expiresInSeconds: 900,
    });
  });
});
