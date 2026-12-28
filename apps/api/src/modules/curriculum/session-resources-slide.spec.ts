import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { R2Client } from "../storage/r2.client";
import type { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import type { CurriculumRepository } from "./curriculum.repository";
import { CurriculumService } from "./curriculum.service";
import type { LessonResourceRecord } from "./curriculum.types";
import { toSafeAsciiFilename } from "./slide-pdf-response";

/**
 * `signSessionResources` đi qua `StorageService` + `R2Client` THẬT; chỉ cấu hình R2 là giả. SDK
 * `getSignedUrl` ký cục bộ nên URL trả về chứa đúng các tham số mà R2 sẽ nhận.
 */
function makeConfigService(): ConfigService<EnvConfig, true> {
  const values: Record<string, string> = {
    R2_BUCKET_NAME: "test-bucket",
    R2_ENDPOINT: "https://example.r2.cloudflarestorage.com",
    R2_ACCESS_KEY_ID: "test-access-key-id",
    R2_SECRET_ACCESS_KEY: "test-secret-access-key",
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>;
}

function makeService(): CurriculumService {
  const storage = new StorageService({} as StorageRepository, new R2Client(makeConfigService()));
  return new CurriculumService(
    {} as PrismaService,
    {} as CurriculumRepository,
    {} as OutboxWriterService,
    {} as AuditWriterService,
    storage,
  );
}

function record(over: Partial<LessonResourceRecord>): LessonResourceRecord {
  return {
    id: 1n,
    title: "Tài liệu",
    resourceType: "template_file",
    storageKey: "tai-lieu/1/file.bin",
    externalUrl: null,
    fileSizeBytes: 2048n,
    ...over,
  } as LessonResourceRecord;
}

describe("CurriculumService.signSessionResources — slide_pdf mở xem trực tiếp", () => {
  it("slide_pdf: URL ký kèm response-content-disposition=inline + application/pdf, TTL 900s", async () => {
    const [dto] = await makeService().signSessionResources([
      record({ title: "Slide Buổi 1 — Đạo đức AI", resourceType: "slide_pdf", storageKey: "slides/1.pdf" }),
    ]);
    const url = new URL(dto?.download_url ?? "");
    expect(url.searchParams.get("response-content-disposition")).toBe(
      'inline; filename="Slide-Buoi-1-Dao-duc-AI.pdf"',
    );
    expect(url.searchParams.get("response-content-type")).toBe("application/pdf");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(JSON.stringify(dto)).not.toContain("storage_key");
  });

  it("template_file: KHÔNG có tham số response-content-* (hành vi cũ)", async () => {
    const [dto] = await makeService().signSessionResources([
      record({ title: "Mẫu bài làm", resourceType: "template_file" }),
    ]);
    const url = new URL(dto?.download_url ?? "");
    expect(url.searchParams.has("response-content-disposition")).toBe(false);
    expect(url.searchParams.has("response-content-type")).toBe(false);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  });

  it("external_link: giữ nguyên external_url, không ký", async () => {
    const [dto] = await makeService().signSessionResources([
      record({ resourceType: "external_link", storageKey: null, externalUrl: "https://example.com/doc" }),
    ]);
    expect(dto).toMatchObject({ external_url: "https://example.com/doc" });
    expect(dto).not.toHaveProperty("download_url");
  });
});

describe("toSafeAsciiFilename", () => {
  it.each([
    ["Slide Buổi 1", "Slide-Buoi-1"],
    ['a"b\r\nc;d', "a-b-c-d"],
    ["../../etc/passwd", "etc-passwd"],
    ["Đạo đức", "Dao-duc"],
    ["!!!", "slide"],
    ["", "slide"],
  ])("%j -> %j", (input, expected) => {
    expect(toSafeAsciiFilename(input)).toBe(expected);
  });
});
