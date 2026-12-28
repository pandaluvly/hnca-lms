import { appendFileSync } from "node:fs";
import test from "node:test";

test("runner executes a test under a literal bracket directory", () => {
  const marker = process.env.HNCA_RUN_TESTS_BRACKET_MARKER;
  if (marker) appendFileSync(marker, "executed\n");
});
