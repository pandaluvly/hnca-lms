import "reflect-metadata";
import { Controller, HttpCode, HttpStatus, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { FileInterceptor } from "@nestjs/platform-express";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { DOCUMENT_MAX_BYTES } from "./assistant-attachments";

/** Uses Nest's actual Multer interceptor and global exception filter, not a hand-thrown exception. */
@Controller("assistant-upload-probe")
class AssistantUploadProbeController {
  @Post()
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor("file", { limits: { files: 1, fileSize: DOCUMENT_MAX_BYTES } }))
  upload(@UploadedFile() file: { size: number }) {
    return { size: file.size };
  }
}

describe("assistant multipart attachment size boundary", () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [AssistantUploadProbeController] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => { await app.close(); });

  it("Multer LIMIT_FILE_SIZE traverses the real filter pipeline as 413 ASSISTANT_ATTACHMENT_TOO_LARGE", async () => {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(DOCUMENT_MAX_BYTES + 1)]), "too-large.txt");
    const response = await fetch(`${baseUrl}/assistant-upload-probe`, { method: "POST", body: form });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "ASSISTANT_ATTACHMENT_TOO_LARGE" },
    });
  });
});
