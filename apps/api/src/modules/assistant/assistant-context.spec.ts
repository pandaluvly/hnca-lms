import { buildContextMessages } from "./assistant-context";
import {
  ASSISTANT_CONTEXT_MAX_CHARS,
  ASSISTANT_CONTEXT_MAX_TURNS,
} from "./assistant.constants";
import type { AssistantStoredTurn } from "./assistant.types";

function pair(i: number, hoiChars = 10, dapChars = 10): AssistantStoredTurn[] {
  return [
    { vai: "hoc_vien", noiDung: `H${i}`.padEnd(hoiChars, "h") },
    { vai: "be_thong", noiDung: `D${i}`.padEnd(dapChars, "d") },
  ];
}

describe("buildContextMessages", () => {
  it("maps hoc_vien to user and be_thong to assistant, oldest first", () => {
    expect(buildContextMessages([...pair(1), ...pair(2)])).toEqual([
      { role: "user", content: "H1hhhhhhhh" },
      { role: "assistant", content: "D1dddddddd" },
      { role: "user", content: "H2hhhhhhhh" },
      { role: "assistant", content: "D2dddddddd" },
    ]);
  });

  it("returns nothing for an empty session", () => {
    expect(buildContextMessages([])).toEqual([]);
  });

  it("keeps only the latest attachment for bytes and summarizes older files", () => {
    const turns: AssistantStoredTurn[] = [
      { vai: "hoc_vien", noiDung: "cũ", tepKey: "a", tepMime: "application/pdf", tepTen: "cu.pdf" }, { vai: "be_thong", noiDung: "r1" },
      { vai: "hoc_vien", noiDung: "mới", tepKey: "b", tepMime: "image/png", tepTen: "moi.png" }, { vai: "be_thong", noiDung: "r2" },
    ];
    expect(buildContextMessages(turns)).toEqual([
      { role: "user", content: "[Tệp: cu.pdf] cũ" }, { role: "assistant", content: "r1" },
      { role: "user", content: "mới" }, { role: "assistant", content: "r2" },
    ]);
  });

  it("keeps at most the turn cap, dropping the oldest pairs", () => {
    const pairs = ASSISTANT_CONTEXT_MAX_TURNS / 2 + 3;
    const turns = Array.from({ length: pairs }, (_, i) => pair(i)).flat();
    const messages = buildContextMessages(turns);
    expect(messages).toHaveLength(ASSISTANT_CONTEXT_MAX_TURNS);
    expect(messages[0]?.content.startsWith("H3")).toBe(true);
    expect(messages.at(-1)?.content.startsWith(`D${pairs - 1}`)).toBe(true);
  });

  it("keeps exactly the turn cap when the session fills it", () => {
    const turns = Array.from({ length: ASSISTANT_CONTEXT_MAX_TURNS / 2 }, (_, i) => pair(i)).flat();
    expect(buildContextMessages(turns)).toHaveLength(ASSISTANT_CONTEXT_MAX_TURNS);
  });

  it("keeps at most the character cap and never splits a pair", () => {
    const big = 1900;
    const turns = [...pair(1, big, big), ...pair(2, big, big), ...pair(3, big, big)];
    const messages = buildContextMessages(turns);
    // Two pairs are 7600 chars and fit; a third pair would make 11400.
    expect(messages.map((m) => m.content.slice(0, 2))).toEqual(["H2", "D2", "H3", "D3"]);
  });

  it("never skips a pair that does not fit to reach an older one", () => {
    const turns = [...pair(1, 10, 10), ...pair(2, 4000, 3990), ...pair(3, 10, 10)];
    expect(buildContextMessages(turns).map((m) => m.content.slice(0, 2))).toEqual(["H3", "D3"]);
  });

  it("caps at 20 turns: thirteen pairs leave the newest ten", () => {
    const turns = Array.from({ length: 13 }, (_, i) => pair(i)).flat();
    const messages = buildContextMessages(turns);
    expect(messages).toHaveLength(20);
    expect(messages[0]?.content.startsWith("H3")).toBe(true);
  });

  it("keeps a session whose total is exactly the character cap", () => {
    const half = ASSISTANT_CONTEXT_MAX_CHARS / 2;
    const messages = buildContextMessages(pair(1, half, half));
    expect(messages).toHaveLength(2);
  });

  it("drops everything when even the newest pair exceeds the character cap", () => {
    expect(buildContextMessages(pair(1, ASSISTANT_CONTEXT_MAX_CHARS, 1))).toEqual([]);
  });

  it("drops an orphan leading answer and an unanswered trailing question", () => {
    const turns: AssistantStoredTurn[] = [
      { vai: "be_thong", noiDung: "orphan answer" },
      ...pair(1),
      { vai: "hoc_vien", noiDung: "unanswered" },
    ];
    expect(buildContextMessages(turns).map((m) => m.content)).toEqual(["H1hhhhhhhh", "D1dddddddd"]);
  });
});
