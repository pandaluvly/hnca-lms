import assert from "node:assert/strict";
import { test } from "node:test";
import { BrevoMailSender } from "./brevo-mail-sender.js";
import { MailSendError } from "./mail-sender.js";

function response(status: number): Response {
  return new Response("provider response is never exposed", { status });
}

test("Brevo adapter maps 201 and every required failing status without treating a non-2xx response as sent", async () => {
  const cases: Array<{ status: number; kind: string }> = [
    { status: 400, kind: "rejected" },
    { status: 401, kind: "auth" },
    { status: 402, kind: "quota" },
    { status: 403, kind: "auth" },
    { status: 429, kind: "quota" },
    { status: 500, kind: "transient" },
  ];

  const sender = new BrevoMailSender({ apiKey: "test-key", from: "no-reply@example.test", fromName: "HNCA" }, async () => response(201));
  await assert.doesNotReject(sender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x" }));

  for (const entry of cases) {
    const failingSender = new BrevoMailSender(
      { apiKey: "test-key", from: "no-reply@example.test", fromName: "HNCA" },
      async () => response(entry.status),
    );
    await assert.rejects(
      failingSender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x" }),
      (error: unknown) => error instanceof MailSendError && error.kind === entry.kind && error.message === entry.kind,
      `HTTP ${entry.status} must be visible as ${entry.kind}`,
    );
  }
});

test("Brevo adapter maps network and timeout failures to transient without retaining provider response data", async (t) => {
  const networkSender = new BrevoMailSender(
    { apiKey: "test-key", from: "no-reply@example.test", fromName: "HNCA" },
    async () => {
      throw new Error("ECONNREFUSED provider body must not be logged");
    },
  );
  await assert.rejects(networkSender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x" }), MailSendError);

  const timeoutSender = new BrevoMailSender(
    { apiKey: "test-key", from: "no-reply@example.test", fromName: "HNCA" },
    async (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        if (!init?.signal) return;
        init.signal.addEventListener(
          "abort",
          () => {
            const error = new Error("request aborted by bounded timeout");
            error.name = "AbortError";
            reject(error);
          },
          { once: true },
        );
      });
    },
  );
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const send = timeoutSender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x" });
  t.mock.timers.tick(10_000);
  await assert.rejects(
    Promise.race([
      send,
      new Promise<never>((_resolve, reject) => setImmediate(() => reject(new Error("bounded timeout did not abort the pending request")))),
    ]),
    (error: unknown) => error instanceof MailSendError && error.kind === "transient" && error.message === "transient",
  );
});

test("missing mail configuration fails visibly instead of silently skipping a send", async () => {
  const sender = new BrevoMailSender({ apiKey: undefined, from: undefined, fromName: undefined }, async () => response(201));
  await assert.rejects(
    sender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x" }),
    (error: unknown) => error instanceof MailSendError && error.kind === "config_missing",
  );
});

test("Brevo adapter gửi tệp đính kèm dưới khoá attachment {name, content} và bỏ khoá khi không có tệp", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const sender = new BrevoMailSender({ apiKey: "test-key", from: "no-reply@example.test", fromName: "HNCA" }, async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return response(201);
  });
  const pdf = Buffer.from("%PDF-1.7 bytes");
  await sender.send({
    to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x",
    attachments: [{ name: "chung-nhan-7K2M-9QXA-4TBD.pdf", contentBase64: pdf.toString("base64") }],
  });
  await sender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x" });
  await sender.send({ to: "student@example.test", subject: "subject", html: "<p>x</p>", text: "x", attachments: [] });
  assert.deepEqual(bodies[0]!.attachment, [{ name: "chung-nhan-7K2M-9QXA-4TBD.pdf", content: pdf.toString("base64") }]);
  assert.equal("attachment" in bodies[1]!, false);
  assert.equal("attachment" in bodies[2]!, false);
});
