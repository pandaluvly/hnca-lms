import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ROOT = new URL("../..", import.meta.url);
const moduleSource = readFileSync(new URL("apps/api/src/modules/assistant/assistant.module.ts", ROOT), "utf8");

function providerBlock(source, token) {
  const provideAt = source.indexOf(`provide: ${token}`);
  assert.ok(provideAt >= 0, `không tìm thấy provider ${token}`);

  const objectStart = source.lastIndexOf("{", provideAt);
  assert.ok(objectStart >= 0, `không tìm thấy đầu provider ${token}`);

  let depth = 0;
  for (let index = objectStart; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return source.slice(objectStart, index + 1);
  }
  assert.fail(`không tìm thấy cuối provider ${token}`);
}

function assertToolFactoryDependencyBoundary(source) {
  for (const token of ["ASSISTANT_GROUP_TOOL_FACTORY", "ASSISTANT_TOOL_FACTORY"]) {
    assert.doesNotMatch(providerBlock(source, token), /AssistantStaffToolsRepository|staffToolsRepository/);
  }
  assert.match(providerBlock(source, "ASSISTANT_STAFF_GROUP_TOOL_FACTORY"), /AssistantStaffToolsRepository/);
}

test("factory private và nhóm lớp không được nhận repository tool nội bộ", () => {
  assertToolFactoryDependencyBoundary(moduleSource);
});

test("đổi thứ tự providers không làm invariant bỏ sót boundary", () => {
  const tokens = ["ASSISTANT_GROUP_TOOL_FACTORY", "ASSISTANT_TOOL_FACTORY", "ASSISTANT_STAFF_GROUP_TOOL_FACTORY"];
  const reorderedProviders = tokens
    .reverse()
    .map((token) => providerBlock(moduleSource, token))
    .join("\n");

  assertToolFactoryDependencyBoundary(reorderedProviders);
});
