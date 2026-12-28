export interface ZaloParsedEvent {
  chatId: string;
  messageId: string;
  chatType: 'PRIVATE' | 'GROUP';
  eventName?: string;
  fromId?: string;
  fromDisplayName?: string;
  text?: string;
  caption?: string;
  photoUrl?: string;
  isBot: boolean;
  zaloDateMs?: bigint | null;
  rawPayload: Record<string, unknown>;
}

export interface ZaloBotApi {
  getMe(): Promise<{ ok: boolean; result?: { id?: string; display_name?: string } }>;
  sendMessage(params: {
    chat_id: string;
    text: string;
    parse_mode?: 'html' | 'markdown';
  }): Promise<{ ok: boolean; result?: { message_id?: string } }>;
  /** Trạng thái "đang soạn tin". Vắng ⇒ bộ gửi coi như typing thất bại. */
  sendChatAction?(params: { chat_id: string; action: 'typing' }): Promise<{ ok: boolean }>;
}
