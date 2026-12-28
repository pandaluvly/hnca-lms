import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import {
  LINK_CHECK_MAX_BODY_BYTES,
  createHttpsTransport,
  kiemTraLinkNopBai,
  laDiaChiCam,
  wrapResponse,
  type LinkTransport,
  type ResolvedAddress,
} from "./link-check";

/**
 * `.ai/DC-nop-bai-qua-zalo.md` §4 phần link — server HTTP cục bộ giả đóng vai host được phép,
 * resolver DNS tiêm được. Transport giả ghi lại địa chỉ đã kiểm mà nó được yêu cầu kết nối tới.
 */

const PUBLIC: ResolvedAddress = { address: "142.250.66.46", family: 4 };

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let server: Server;
let port: number;
let handler: Handler = (_req, res) => res.end("ok");
const openSockets = new Set<import("node:net").Socket>();

beforeAll(async () => {
  server = createServer((req, res) => handler(req, res));
  server.on("connection", (socket) => {
    openSockets.add(socket);
    socket.on("close", () => openSockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const socket of openSockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
});

interface Seen {
  host: string;
  path: string;
  address: string;
}

/** Chuyển mọi request sang server cục bộ, giữ host/path gốc trong header để handler định tuyến. */
function localTransport(seen: Seen[], drained: number[] = []): LinkTransport {
  return ({ address, url, signal }) =>
    new Promise((resolve, reject) => {
      seen.push({ host: url.hostname, path: url.pathname, address: address.address });
      const req = httpRequest(
        { host: "127.0.0.1", port, path: `${url.pathname}${url.search}`, headers: { "x-host": url.hostname }, signal, agent: false },
        (res) => {
          const wrapped = wrapResponse(res);
          resolve({
            ...wrapped,
            drain: async (max) => {
              const n = await wrapped.drain(max);
              drained.push(n);
              return n;
            },
          });
        },
      );
      req.once("error", reject);
      req.end();
    });
}

function resolver(map: Record<string, ResolvedAddress[] | Array<ResolvedAddress[]>>) {
  const calls: Record<string, number> = {};
  return async (hostname: string): Promise<ResolvedAddress[]> => {
    const entry = map[hostname] ?? [PUBLIC];
    const n = calls[hostname] ?? 0;
    calls[hostname] = n + 1;
    if (entry.length > 0 && Array.isArray(entry[0])) {
      const seq = entry as ResolvedAddress[][];
      return seq[Math.min(n, seq.length - 1)]!;
    }
    return entry as ResolvedAddress[];
  };
}

function redirectTo(location: string, status = 302): Handler {
  return (_req, res) => {
    res.writeHead(status, { location });
    res.end();
  };
}

describe("laDiaChiCam", () => {
  test.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.100.100.100",
    "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd7a:115c:a1e0::1", "fd00:ec2::254", "::ffff:127.0.0.1",
    "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::a00:1", "not-an-ip",
  ])("%s bị chặn", (address) => {
    expect(laDiaChiCam(address)).toBe(true);
  });

  test.each(["142.250.66.46", "8.8.8.8", "100.128.0.1", "2607:f8b0:4004:800::200e"])("%s được phép", (address) => {
    expect(laDiaChiCam(address)).toBe(false);
  });
});

describe("kiemTraLinkNopBai", () => {
  let seen: Seen[];
  beforeEach(() => {
    seen = [];
    handler = (_req, res) => res.end("<html>bài làm</html>");
  });

  test("200 trên host được phép ⇒ ok, kết nối tới đúng địa chỉ đã kiểm", async () => {
    const result = await kiemTraLinkNopBai("https://docs.google.com/document/d/abc/edit", {
      resolve: resolver({}),
      transport: localTransport(seen),
    });
    expect(result).toBe("ok");
    expect(seen).toEqual([{ host: "docs.google.com", path: "/document/d/abc/edit", address: PUBLIC.address }]);
  });

  test.each([
    ["host lạ", "https://evil.example/x"],
    ["http", "http://drive.google.com/file/d/x"],
    ["port lạ", "https://drive.google.com:8443/file/d/x"],
    ["có thông tin đăng nhập", "https://user:pass@drive.google.com/file/d/x"],
    ["IP trần", "https://169.254.169.254/latest/meta-data"],
    ["subdomain lạ của host được phép", "https://drive.google.com.evil.example/x"],
    ["không phải URL", "drive.google.com/file/d/x"],
  ])("%s ⇒ not_allowed, không gọi mạng", async (_name, url) => {
    const result = await kiemTraLinkNopBai(url, { resolve: resolver({}), transport: localTransport(seen) });
    expect(result).toBe("not_allowed");
    expect(seen).toHaveLength(0);
  });

  test.each([
    ["127.0.0.1", { address: "127.0.0.1", family: 4 }],
    ["10.x", { address: "10.0.0.5", family: 4 }],
    ["metadata", { address: "169.254.169.254", family: 4 }],
    ["Tailscale", { address: "100.101.102.103", family: 4 }],
    ["IPv6 loopback", { address: "::1", family: 6 }],
    ["IPv6 mapped", { address: "::ffff:10.0.0.1", family: 6 }],
  ] as Array<[string, ResolvedAddress]>)("DNS trả địa chỉ nội bộ (%s) ⇒ not_allowed, không kết nối", async (_name, address) => {
    const result = await kiemTraLinkNopBai("https://drive.google.com/file/d/x", {
      resolve: resolver({ "drive.google.com": [address] }),
      transport: localTransport(seen),
    });
    expect(result).toBe("not_allowed");
    expect(seen).toHaveLength(0);
  });

  test("DNS trả một địa chỉ công khai kèm một địa chỉ nội bộ ⇒ not_allowed", async () => {
    const result = await kiemTraLinkNopBai("https://drive.google.com/file/d/x", {
      resolve: resolver({ "drive.google.com": [PUBLIC, { address: "10.0.0.1", family: 4 }] }),
      transport: localTransport(seen),
    });
    expect(result).toBe("not_allowed");
    expect(seen).toHaveLength(0);
  });

  test("redirect sang host lạ ⇒ not_allowed, không theo", async () => {
    handler = redirectTo("https://evil.example/steal");
    const result = await kiemTraLinkNopBai("https://youtu.be/abc", { resolve: resolver({}), transport: localTransport(seen) });
    expect(result).toBe("not_allowed");
    expect(seen.map((s) => s.host)).toEqual(["youtu.be"]);
  });

  test.each([
    ["127.0.0.1", "https://127.0.0.1/admin"],
    ["10.x", "http://10.0.0.1/"],
    ["metadata", "http://169.254.169.254/latest/meta-data/"],
  ])("redirect thẳng sang %s ⇒ not_allowed, không theo", async (_name, location) => {
    handler = redirectTo(location);
    const result = await kiemTraLinkNopBai("https://youtu.be/abc", { resolve: resolver({}), transport: localTransport(seen) });
    expect(result).toBe("not_allowed");
    expect(seen).toHaveLength(1);
  });

  test("redirect sang host được phép nhưng DNS lần này trả IP nội bộ (rebinding) ⇒ not_allowed, không kết nối bước 2", async () => {
    handler = (req, res) => {
      if (req.headers["x-host"] === "youtu.be") return redirectTo("https://www.youtube.com/watch?v=abc")(req, res);
      res.end("không được tới đây");
    };
    const result = await kiemTraLinkNopBai("https://youtu.be/abc", {
      resolve: resolver({ "www.youtube.com": [{ address: "169.254.169.254", family: 4 }] }),
      transport: localTransport(seen),
    });
    expect(result).toBe("not_allowed");
    expect(seen.map((s) => s.host)).toEqual(["youtu.be"]);
  });

  test("redirect hợp lệ giữa các host được phép ⇒ theo và kết nối tới địa chỉ đã kiểm của từng bước", async () => {
    const second: ResolvedAddress = { address: "172.217.1.1", family: 4 };
    handler = (req, res) => {
      if (req.headers["x-host"] === "youtu.be") return redirectTo("https://www.youtube.com/watch?v=abc", 301)(req, res);
      res.end("video");
    };
    const result = await kiemTraLinkNopBai("https://youtu.be/abc", {
      resolve: resolver({ "www.youtube.com": [second] }),
      transport: localTransport(seen),
    });
    expect(result).toBe("ok");
    expect(seen).toEqual([
      { host: "youtu.be", path: "/abc", address: PUBLIC.address },
      { host: "www.youtube.com", path: "/watch", address: second.address },
    ]);
  });

  test("quá 3 bước redirect ⇒ blocked", async () => {
    let n = 0;
    handler = (req, res) => redirectTo(`https://drive.google.com/r${++n}`)(req, res);
    const result = await kiemTraLinkNopBai("https://drive.google.com/r0", { resolve: resolver({}), transport: localTransport(seen) });
    expect(result).toBe("blocked");
    expect(seen).toHaveLength(4);
  });

  test.each([
    ["Google", "https://accounts.google.com/ServiceLogin?continue=x"],
    ["Canva", "https://www.canva.com/login?redirect=x"],
  ])("chuyển sang trang đăng nhập %s ⇒ private, không theo", async (_name, location) => {
    handler = redirectTo(location);
    const result = await kiemTraLinkNopBai("https://drive.google.com/file/d/x/view", { resolve: resolver({}), transport: localTransport(seen) });
    expect(result).toBe("private");
    expect(seen).toHaveLength(1);
  });

  test.each([[401], [403]])("%i ⇒ private", async (status) => {
    handler = (_req, res) => {
      res.statusCode = status;
      res.end("denied");
    };
    expect(await kiemTraLinkNopBai("https://www.canva.com/design/x/view", { resolve: resolver({}), transport: localTransport(seen) })).toBe("private");
  });

  test.each([[429], [404], [500]])("%i ⇒ blocked", async (status) => {
    handler = (_req, res) => {
      res.statusCode = status;
      res.end("x");
    };
    expect(await kiemTraLinkNopBai("https://www.canva.com/design/x/view", { resolve: resolver({}), transport: localTransport(seen) })).toBe("blocked");
  });

  test("server không trả lời ⇒ timeout", async () => {
    handler = () => undefined;
    const started = Date.now();
    const result = await kiemTraLinkNopBai("https://drive.google.com/file/d/x", {
      resolve: resolver({}),
      transport: localTransport(seen),
      timeoutMs: 200,
    });
    expect(result).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("DNS treo ⇒ timeout", async () => {
    const result = await kiemTraLinkNopBai("https://drive.google.com/file/d/x", {
      resolve: () => new Promise<ResolvedAddress[]>(() => undefined),
      transport: localTransport(seen),
      timeoutMs: 200,
    });
    expect(result).toBe("timeout");
  });

  test("body lớn ⇒ chỉ đọc tối đa 64 KB rồi đóng", async () => {
    const drained: number[] = [];
    handler = (_req, res) => {
      const chunk = Buffer.alloc(16 * 1024, 97);
      let sent = 0;
      const pump = (): void => {
        while (sent < 4 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) {
            res.once("drain", pump);
            return;
          }
        }
        res.end();
      };
      res.on("close", () => undefined);
      pump();
    };
    const result = await kiemTraLinkNopBai("https://drive.google.com/file/d/x", {
      resolve: resolver({}),
      transport: localTransport(seen, drained),
    });
    expect(result).toBe("ok");
    expect(drained).toHaveLength(1);
    expect(drained[0]).toBeGreaterThanOrEqual(LINK_CHECK_MAX_BODY_BYTES);
    expect(drained[0]).toBeLessThan(LINK_CHECK_MAX_BODY_BYTES + 128 * 1024);
  });

  test("log chỉ chứa enum kết quả — không URL, không host, không body", async () => {
    const lines: string[] = [];
    const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(String(args[0]));
      }),
    );
    try {
      handler = (_req, res) => res.end("BODY-BI-MAT");
      await kiemTraLinkNopBai("https://docs.google.com/document/d/SECRET-ID/edit?token=SECRET", {
        resolve: resolver({}),
        transport: localTransport(seen),
      });
      handler = redirectTo("https://accounts.google.com/ServiceLogin?SECRET");
      await kiemTraLinkNopBai("https://drive.google.com/file/d/SECRET-ID", { resolve: resolver({}), transport: localTransport(seen) });
      await kiemTraLinkNopBai("https://evil.example/SECRET-ID", { resolve: resolver({}), transport: localTransport(seen) });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(lines).toEqual(["link-check: ok", "link-check: private", "link-check: not_allowed"]);
  });
});

describe("createHttpsTransport — kết nối tới địa chỉ đã kiểm, không hỏi DNS lần hai", () => {
  let dir: string;
  let tls: import("node:https").Server;
  let tlsPort: number;
  let cert: Buffer;
  const received: Array<{ cookie: string | undefined; authorization: string | undefined; host: string | undefined }> = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "link-check-"));
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"),
      "-subj", "/CN=drive.google.com", "-addext", "subjectAltName=DNS:drive.google.com",
    ], { stdio: "ignore" });
    cert = readFileSync(join(dir, "cert.pem"));
    tls = createHttpsServer({ key: readFileSync(join(dir, "key.pem")), cert }, (req, res) => {
      received.push({ cookie: req.headers.cookie, authorization: req.headers.authorization, host: req.headers.host });
      res.end("ok");
    });
    await new Promise<void>((resolve) => tls.listen(0, "127.0.0.1", resolve));
    tlsPort = (tls.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve) => tls.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  test("tới 127.0.0.1 dù hostname là drive.google.com, SNI/chứng chỉ theo hostname, không gửi cookie", async () => {
    const transport = createHttpsTransport({ ca: cert, port: tlsPort });
    const controller = new AbortController();
    const response = await transport({
      address: { address: "127.0.0.1", family: 4 },
      url: new URL("https://drive.google.com/file/d/x"),
      signal: controller.signal,
    });
    await response.drain(LINK_CHECK_MAX_BODY_BYTES);
    expect(response.status).toBe(200);
    expect(received).toEqual([{ cookie: undefined, authorization: undefined, host: "drive.google.com" }]);
  });

  test("chứng chỉ không khớp hostname ⇒ lỗi (không bỏ qua kiểm chứng chỉ)", async () => {
    const transport = createHttpsTransport({ ca: cert, port: tlsPort });
    await expect(transport({
      address: { address: "127.0.0.1", family: 4 },
      url: new URL("https://docs.google.com/document/d/x"),
      signal: new AbortController().signal,
    })).rejects.toThrow();
  });
});
