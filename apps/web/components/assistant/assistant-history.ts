import { boNguCanhBai } from "@/lib/hoi-be-thong";
import type { AssistantSessionTurn } from "@/lib/schemas";

export type Message = { readonly question: string; readonly reply: string; readonly tep?: AssistantSessionTurn["tep"] };

/** Ghép các lượt `user` → `assistant` liền nhau thành cặp hỏi/đáp; lượt lẻ (không đủ cặp) bị bỏ. */
export function pairTurns(turns: readonly AssistantSessionTurn[]): readonly Message[] {
  const pairs: Message[] = [];
  for (let index = 0; index < turns.length; ) {
    const question = turns[index];
    const reply = turns[index + 1];
    if (question?.role === "user" && reply?.role === "assistant") {
      pairs.push({ question: boNguCanhBai(question.content), reply: reply.content, ...(question.tep ? { tep: question.tep } : {}) });
      index += 2;
    } else {
      index += 1;
    }
  }
  return pairs;
}
