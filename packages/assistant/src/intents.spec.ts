import assert from "node:assert/strict";
import { test } from "node:test";
import { SENSITIVE_INTENTS, type AssistantIntent } from "./intents.js";

const ALL_INTENTS: AssistantIntent[] = [
  "ask_knowledge",
  "view_schedule",
  "view_assignments",
  "escalate_mentor",
];

test("SENSITIVE_INTENTS chứa ĐÚNG MỘT ý định: escalate_mentor (DR §4.1 — V1 rút về đúng một hành động ghi)", () => {
  assert.deepEqual([...SENSITIVE_INTENTS], ["escalate_mentor"]);
});

test("Mọi ý định KHÁC escalate_mentor đều KHÔNG nằm trong SENSITIVE_INTENTS (đều là ĐỌC)", () => {
  for (const intent of ALL_INTENTS) {
    if (intent === "escalate_mentor") continue;
    assert.ok(!SENSITIVE_INTENTS.includes(intent), `"${intent}" không được coi là nhạy cảm`);
  }
});
