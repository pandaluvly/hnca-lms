import { CopyObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { THUMBNAIL_LOCK_TIMEOUT_MS, THUMBNAIL_TRANSACTION_TIMEOUT_MS } from "../catalog/catalog.repository";
import {
  R2Client,
  R2_CONNECTION_TIMEOUT_MS,
  R2_MAX_ATTEMPTS,
  R2PreconditionFailedError,
  R2_REQUEST_TIMEOUT_MS,
} from "./r2.client";

const SMITHY_MAX_RETRY_DELAY_MS = 20_000;
const SMITHY_THROTTLING_RETRY_DELAY_BASE_MS = 500;

function worstCaseR2CallMs(): number {
  const retryBackoffMs = Array.from({ length: R2_MAX_ATTEMPTS - 1 }, (_, index) =>
    Math.min(
      SMITHY_MAX_RETRY_DELAY_MS,
      2 ** (index + 1) * SMITHY_THROTTLING_RETRY_DELAY_BASE_MS,
    ),
  ).reduce((total, delay) => total + delay, 0);
  return R2_MAX_ATTEMPTS * (R2_CONNECTION_TIMEOUT_MS + R2_REQUEST_TIMEOUT_MS) + retryBackoffMs;
}

/** Test `R2Client` trực tiếp bằng spy trên `S3Client.prototype.send`, không tạo kết nối mạng. */
function makeConfigService(): ConfigService<EnvConfig, true> {
  const values: Record<string, string> = {
    R2_BUCKET_NAME: "test-bucket",
    R2_ENDPOINT: "https://example.r2.cloudflarestorage.com",
    R2_ACCESS_KEY_ID: "test-access-key-id",
    R2_SECRET_ACCESS_KEY: "test-secret-access-key",
  };
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

describe("R2Client.headObject", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("200 OK -> trả { sizeBytes, contentType } đọc từ ContentLength/ContentType", async () => {
    jest.spyOn(S3Client.prototype, "send").mockResolvedValue({
      ContentLength: 1024,
      ContentType: "application/pdf",
    } as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/u.pdf")).resolves.toEqual({
      sizeBytes: 1024,
      contentType: "application/pdf",
    });
  });

  it("200 OK nhưng KHÔNG có Content-Type (R2 không trả) -> contentType: null, KHÔNG throw", async () => {
    jest.spyOn(S3Client.prototype, "send").mockResolvedValue({
      ContentLength: 512,
    } as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/u.pdf")).resolves.toEqual({
      sizeBytes: 512,
      contentType: null,
    });
  });

  it("404 với err.name = 'NotFound' -> trả null (object không tồn tại)", async () => {
    const err = Object.assign(new Error("Not Found"), { name: "NotFound" });
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(err as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/missing.pdf")).resolves.toBeNull();
  });

  it("404 qua $metadata.httpStatusCode (không có err.name = 'NotFound') -> vẫn trả null", async () => {
    const err = Object.assign(new Error("Not Found"), {
      $metadata: { httpStatusCode: 404 },
    });
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(err as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/missing.pdf")).resolves.toBeNull();
  });

  /**
   * Mã đúng "thiếu object" chỉ là 404 — 5xx là R2 GẶP LỖI, không phải "chắc chắn không có file".
   * `SubmissionsService.verifyUploadedFileOnStorage` phân biệt "thiếu object" (từ chối lượt nộp,
   * `FILE_NOT_VERIFIED_ON_STORAGE`) với "R2 không với tới được" (lỗi tạm thời,
   * `UPSTREAM_UNAVAILABLE`, vé giữ nguyên) — nếu `headObject` gộp 5xx vào "trả null" thì R2 gặp sự
   * cố hạ tầng sẽ bị hiểu nhầm thành "học viên chưa tải file", từ chối oan một lượt nộp hợp lệ.
   */
  it("5xx (R2 lỗi hạ tầng) -> ném NGUYÊN VẸN, KHÔNG coi là 'thiếu object'", async () => {
    const err = Object.assign(new Error("Internal Server Error"), {
      $metadata: { httpStatusCode: 500 },
    });
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(err as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/u.pdf")).rejects.toThrow(
      "Internal Server Error",
    );
  });

  it("lỗi mạng (không có $metadata, không có name) -> ném NGUYÊN VẸN, KHÔNG coi là 'thiếu object'", async () => {
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(new Error("ETIMEDOUT") as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/u.pdf")).rejects.toThrow("ETIMEDOUT");
  });

  /**
   * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4) — timeout của
   * `@smithy/node-http-handler` ném `Error` với `name: "TimeoutError"`, KHÔNG có
   * `$metadata.httpStatusCode` (xem docstring `R2Client.headObject`) — case này KHÁC hai test
   * 404 ở trên (chúng có `name: "NotFound"` hoặc `$metadata.httpStatusCode: 404`) và khác test
   * "lỗi mạng" ngay trên (không có `name` nào cả). Test riêng để khoá ĐÚNG mutation D23 nêu: nếu
   * `isMissingObjectError` bị sửa thêm nhánh coi `name === "TimeoutError"` là "thiếu object", test
   * này đỏ ngay (hai test kia không bắt được mutation cụ thể đó vì `name` khác nhau).
   */
  it("timeout (TimeoutError của @smithy/node-http-handler, không có $metadata) -> ném NGUYÊN VẸN, KHÔNG coi là 'thiếu object'", async () => {
    const err = Object.assign(
      new Error(
        "@smithy/node-http-handler - the request socket timed out after 5000 ms of inactivity",
      ),
      { name: "TimeoutError" },
    );
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(err as never);
    const client = new R2Client(makeConfigService());

    await expect(client.headObject("btvn/1/2/3/u.pdf")).rejects.toThrow(/timed out/);
  });

  /**
   * D23 — trần thời gian phải nằm ở CẤU HÌNH client thật (`requestHandler`/`maxAttempts` của
   * `@aws-sdk/client-s3`), không phải một hằng số vô nghĩa không ai đọc. Đọc lại config đã resolve
   * trên chính `S3Client` construct bởi `R2Client` (không mock `S3Client` ở test này — cần cấu
   * hình THẬT được truyền vào constructor). Mutation "bỏ trần" (xoá `requestHandler`/`maxAttempts`
   * khỏi constructor `R2Client`) làm `connectionTimeout`/`requestTimeout` thành `undefined` và
   * `maxAttempts` về mặc định SDK (3) — test này đỏ.
   */
  it("S3Client dựng với timeout và số lần thử đã cấu hình", async () => {
    const client = new R2Client(makeConfigService());
    const s3 = (client as unknown as { s3: S3Client }).s3;

    const handlerConfig = (await (
      s3.config.requestHandler as unknown as {
        configProvider: Promise<{
          connectionTimeout?: number;
          requestTimeout?: number;
        }>;
      }
    ).configProvider) as { connectionTimeout?: number; requestTimeout?: number };
    expect(handlerConfig.connectionTimeout).toBe(R2_CONNECTION_TIMEOUT_MS);
    expect(handlerConfig.requestTimeout).toBe(R2_REQUEST_TIMEOUT_MS);

    const maxAttemptsProvider = s3.config.maxAttempts as unknown as
      | number
      | (() => Promise<number>);
    const maxAttempts =
      typeof maxAttemptsProvider === "function"
        ? await maxAttemptsProvider()
        : maxAttemptsProvider;
    expect(maxAttempts).toBe(R2_MAX_ATTEMPTS);
  });

  it("timeout transaction ảnh bìa gấp ít nhất hai lần lock rồi HEAD và xoá xấu nhất", () => {
    const perCallMs = worstCaseR2CallMs();
    const headThenDeleteMs = perCallMs * 2;
    const lockThenHeadThenDeleteMs =
      THUMBNAIL_LOCK_TIMEOUT_MS + headThenDeleteMs;

    expect(lockThenHeadThenDeleteMs).toBe(
      THUMBNAIL_LOCK_TIMEOUT_MS + headThenDeleteMs,
    );
    expect(THUMBNAIL_TRANSACTION_TIMEOUT_MS).toBeGreaterThanOrEqual(
      lockThenHeadThenDeleteMs * 2,
    );
  });
});

describe("R2Client attachment object methods", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("putObject gửi nguyên bytes và MIME", async () => {
    const send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
    const client = new R2Client(makeConfigService());
    const bytes = new Uint8Array([1, 2, 3]);

    await client.putObject("tro-ly/1/a/file.png", bytes, "image/png");

    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0]?.[0] as { input: unknown }).input).toEqual({
      Bucket: "test-bucket",
      Key: "tro-ly/1/a/file.png",
      Body: bytes,
      ContentType: "image/png",
    });
  });

  it("getObject đổi body R2 thành Uint8Array và từ chối body vắng", async () => {
    const transformToByteArray = jest.fn().mockResolvedValue(new Uint8Array([4, 5]));
    jest.spyOn(S3Client.prototype, "send").mockResolvedValue({ Body: { transformToByteArray } } as never);
    const client = new R2Client(makeConfigService());

    await expect(client.getObject("tro-ly/1/a/file.png")).resolves.toEqual(new Uint8Array([4, 5]));
    expect(transformToByteArray).toHaveBeenCalledTimes(1);

    jest.spyOn(S3Client.prototype, "send").mockResolvedValueOnce({} as never);
    await expect(client.getObject("tro-ly/1/a/missing.png")).rejects.toThrow("R2_GET_OBJECT_BODY_MISSING");
  });

  it("deleteObjects trả chỉ key được R2 xác nhận và không gọi mạng khi mảng rỗng", async () => {
    const send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue({
      Deleted: [{ Key: "tro-ly/1/a/ok.png" }],
      Errors: [{ Key: "tro-ly/1/a/failed.png" }],
    } as never);
    const client = new R2Client(makeConfigService());

    await expect(client.deleteObjects(["tro-ly/1/a/ok.png", "tro-ly/1/a/failed.png"])).resolves.toEqual([
      "tro-ly/1/a/ok.png",
    ]);
    await expect(client.deleteObjects([])).resolves.toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0]?.[0] as { input: unknown }).input).toEqual({
      Bucket: "test-bucket",
      Delete: { Objects: [{ Key: "tro-ly/1/a/ok.png" }, { Key: "tro-ly/1/a/failed.png" }] },
    });
  });

  it("deleteObjects từ chối khoá zoom-recordings/ (kể cả lẫn trong lô khác) và không gọi mạng", async () => {
    const send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue({ Deleted: [] } as never);
    const client = new R2Client(makeConfigService());

    await expect(client.deleteObjects(["zoom-recordings/1/2/abc/f.mp4"])).rejects.toThrow("zoom-recordings/");
    await expect(client.deleteObjects(["tro-ly/1/a/ok.png", "/zoom-recordings/1/2/abc/f.mp4"])).rejects.toThrow("zoom-recordings/");
    expect(send).not.toHaveBeenCalled();
  });

  it("deleteObjects không suy diễn xoá thành công từ response chỉ có Errors", async () => {
    jest.spyOn(S3Client.prototype, "send").mockResolvedValue({
      Errors: [{ Key: "tro-ly/1/a/failed.png" }],
    } as never);
    const client = new R2Client(makeConfigService());

    await expect(client.deleteObjects(["tro-ly/1/a/failed.png"])).resolves.toEqual([]);
  });
});

describe("R2Client.getObjectPrefix / getObjectRange / copyObjectIfMatch", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function body(bytes: number[]) {
    return { Body: { transformToByteArray: async () => new Uint8Array(bytes) } };
  }

  it("gửi đúng Range bytes=0-(n-1) + If-Match, cắt đúng n byte", async () => {
    const send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue(body([1, 2, 3, 4, 5]) as never);
    const client = new R2Client(makeConfigService());
    await expect(client.getObjectPrefix("k/a.pdf", 4, '"e1"')).resolves.toEqual(new Uint8Array([1, 2, 3, 4]));
    const cmd = send.mock.calls[0]![0] as GetObjectCommand;
    expect(cmd).toBeInstanceOf(GetObjectCommand);
    expect(cmd.input).toEqual({ Bucket: "test-bucket", Key: "k/a.pdf", Range: "bytes=0-3", IfMatch: '"e1"' });
  });

  it("range đuôi gửi bytes=-n", async () => {
    const send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue(body([7]) as never);
    const client = new R2Client(makeConfigService());
    await client.getObjectRange("k/a.docx", { suffix: 100 });
    expect((send.mock.calls[0]![0] as GetObjectCommand).input.Range).toBe("bytes=-100");
  });

  it("404 / NoSuchKey ⇒ null", async () => {
    const client = new R2Client(makeConfigService());
    jest.spyOn(S3Client.prototype, "send").mockRejectedValueOnce(Object.assign(new Error("x"), { $metadata: { httpStatusCode: 404 } }) as never);
    await expect(client.getObjectPrefix("k", 4)).resolves.toBeNull();
    jest.spyOn(S3Client.prototype, "send").mockRejectedValueOnce(Object.assign(new Error("x"), { name: "NoSuchKey" }) as never);
    await expect(client.getObjectPrefix("k", 4)).resolves.toBeNull();
  });

  it("412 ⇒ R2PreconditionFailedError (object đã đổi so với ETag)", async () => {
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(Object.assign(new Error("x"), { $metadata: { httpStatusCode: 412 } }) as never);
    const client = new R2Client(makeConfigService());
    await expect(client.getObjectPrefix("k", 4, '"e1"')).rejects.toBeInstanceOf(R2PreconditionFailedError);
    await expect(client.copyObjectIfMatch("a", "b", '"e1"')).rejects.toBeInstanceOf(R2PreconditionFailedError);
  });

  it("lỗi hạ tầng (5xx, timeout) ném NGUYÊN VẸN, không thành null", async () => {
    const infra = Object.assign(new Error("boom"), { $metadata: { httpStatusCode: 503 } });
    jest.spyOn(S3Client.prototype, "send").mockRejectedValue(infra as never);
    const client = new R2Client(makeConfigService());
    await expect(client.getObjectPrefix("k", 4)).rejects.toBe(infra);
    await expect(client.copyObjectIfMatch("a", "b", '"e"')).rejects.toBe(infra);
  });

  it("copyObjectIfMatch gửi CopySource bucket/key + CopySourceIfMatch", async () => {
    const send = jest.spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
    const client = new R2Client(makeConfigService());
    await expect(client.copyObjectIfMatch("knowledge-staging/cohort/1/u v.pdf", "knowledge/cohort/1/u.pdf", '"e9"')).resolves.toBe(true);
    const cmd = send.mock.calls[0]![0] as CopyObjectCommand;
    expect(cmd).toBeInstanceOf(CopyObjectCommand);
    expect(cmd.input).toEqual({
      Bucket: "test-bucket",
      Key: "knowledge/cohort/1/u.pdf",
      CopySource: "test-bucket/knowledge-staging/cohort/1/u%20v.pdf",
      CopySourceIfMatch: '"e9"',
    });
  });
});

describe("R2Client.createPresignedGetUrl — header phản hồi", () => {
  it("ký ResponseContentType + ResponseContentDisposition vào URL khi được truyền", async () => {
    const client = new R2Client(makeConfigService());
    const url = new URL(
      await client.createPresignedGetUrl({
        storageKey: "knowledge/cohort/1/u.md",
        expiresInSeconds: 60,
        responseContentType: "text/plain; charset=utf-8",
        responseContentDisposition: 'attachment; filename="tai-lieu-1.md"',
      }),
    );
    expect(url.searchParams.get("response-content-type")).toBe("text/plain; charset=utf-8");
    expect(url.searchParams.get("response-content-disposition")).toBe('attachment; filename="tai-lieu-1.md"');
    expect(url.searchParams.get("X-Amz-SignedHeaders")).not.toBeNull();
  });

  it("không truyền thì không thêm tham số (các luồng cũ giữ nguyên)", async () => {
    const client = new R2Client(makeConfigService());
    const url = new URL(await client.createPresignedGetUrl({ storageKey: "btvn/a.pdf", expiresInSeconds: 60 }));
    expect(url.searchParams.has("response-content-type")).toBe(false);
    expect(url.searchParams.has("response-content-disposition")).toBe(false);
  });
});
