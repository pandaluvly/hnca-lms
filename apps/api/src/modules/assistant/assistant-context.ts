import {
  ASSISTANT_CONTEXT_MAX_CHARS,
  ASSISTANT_CONTEXT_MAX_TURNS,
} from "./assistant.constants";
import type { AssistantConversationMessage, AssistantStoredTurn } from "./assistant.types";

export interface AssistantContext {
  messages: AssistantConversationMessage[];
  /** The index in `messages` belonging to the newest attachment's own user turn. */
  latestAttachmentMessageIndex?: number;
}

/**
 * Dựng phần lịch sử của `messages` từ các lượt đã lưu (cũ → mới): ghép thành cặp hỏi/đáp, bỏ lượt lẻ
 * ở đầu, rồi giữ các cặp MỚI NHẤT còn vừa trần lượt và ký tự. Cắt từ cặp cũ nhất và không bao giờ
 * cắt giữa một cặp — một câu trả lời mồ côi khiến model thấy mình tự nói mà không có câu hỏi.
 */
export function buildAssistantContext(turns: readonly AssistantStoredTurn[]): AssistantContext {
  const pairs: Array<[AssistantStoredTurn, AssistantStoredTurn]> = [];
  for (let i = 0; i < turns.length; ) {
    const hoi = turns[i];
    const dap = turns[i + 1];
    if (hoi?.vai === "hoc_vien" && dap?.vai === "be_thong") {
      pairs.push([hoi, dap]);
      i += 2;
    } else {
      i += 1;
    }
  }

  const kept: Array<[AssistantStoredTurn, AssistantStoredTurn]> = [];
  let totalTurns = 0;
  let totalChars = 0;
  for (let i = pairs.length - 1; i >= 0; i -= 1) {
    const pair = pairs[i];
    if (!pair) break;
    const chars = pair[0].noiDung.length + pair[1].noiDung.length;
    if (totalTurns + 2 > ASSISTANT_CONTEXT_MAX_TURNS || totalChars + chars > ASSISTANT_CONTEXT_MAX_CHARS) break;
    kept.unshift(pair);
    totalTurns += 2;
    totalChars += chars;
  }

  const newestAttachment = pairs.map(([hoi]) => hoi).filter((turn) => turn.tepKey && turn.tepMime && turn.tepTen).at(-1);
  let latestAttachmentMessageIndex: number | undefined;
  const messages = kept.flatMap(([hoi, dap]) => {
    const user = { role: "user" as const, content: hoi !== newestAttachment && hoi.tepKey && hoi.tepMime && hoi.tepTen ? `${hoi.tepMime.startsWith("image/") ? "[Ảnh]" : `[Tệp: ${hoi.tepTen}]`} ${hoi.noiDung}` : hoi.noiDung };
    return [user, { role: "assistant" as const, content: dap.noiDung }];
  });
  for (let i = 0; i < kept.length; i += 1) {
    if (kept[i]?.[0] === newestAttachment) {
      latestAttachmentMessageIndex = i * 2;
      break;
    }
  }
  return { messages, latestAttachmentMessageIndex };
}

export function buildContextMessages(turns: readonly AssistantStoredTurn[]): AssistantConversationMessage[] {
  return buildAssistantContext(turns).messages;
}
