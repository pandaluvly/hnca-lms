import { Body, Controller, Get, Module, Post, Query, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { AddressInfo } from "node:net";
import { applyHttpMiddleware, configureHttpApp } from "./configure-http-app";

@Controller()
class EchoController {
  @Post("echo")
  body(@Body() body: unknown): { body: unknown } {
    return { body: body === undefined ? "undefined" : body };
  }

  @Get("echo")
  query(@Query() query: unknown): unknown {
    return query;
  }

  @Get("health/live")
  health(): { ok: true } {
    return { ok: true };
  }
}

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ TRUST_PROXY_HOPS: 1 })] })],
  controllers: [EchoController],
})
class EchoModule implements NestModule {
  // Dùng đúng dây nối middleware của production, không lắp lại.
  configure(consumer: MiddlewareConsumer): void {
    applyHttpMiddleware(consumer);
  }
}

describe("Hợp đồng HTTP mà hash idempotency và DTO dựa vào", () => {
  let base: string;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const app = await NestFactory.create(EchoModule, { rawBody: true, logger: false });
    configureHttpApp(app);
    await app.listen(0, "127.0.0.1");
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    close = () => app.close();
  });
  afterAll(() => close());

  it("request không có body cho ra {} chứ không phải undefined", async () => {
    const res = await fetch(`${base}/v1/echo`, { method: "POST" });
    expect(await res.json()).toEqual({ body: {} });
  });

  it("body JSON giữ nguyên", async () => {
    const res = await fetch(`${base}/v1/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ a: null, b: [1] }),
    });
    expect(await res.json()).toEqual({ body: { a: null, b: [1] } });
  });

  it("query dạng mảng và lồng được đọc bằng qs", async () => {
    const res = await fetch(`${base}/v1/echo?a[]=1&a[]=2&b[c]=3&d=4&d=5`);
    expect(await res.json()).toEqual({ a: ["1", "2"], b: { c: "3" }, d: ["4", "5"] });
  });

  it("health/* nằm ngoài prefix v1", async () => {
    expect((await fetch(`${base}/health/live`)).status).toBe(200);
    expect((await fetch(`${base}/v1/health/live`)).status).toBe(404);
  });
});
