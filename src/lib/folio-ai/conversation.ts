export interface ConversationMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Keeps the newest messages that fit in `budget` characters, so a long chat is shortened from its
 * oldest end instead of being refused. The newest message is always kept (cut if it is enormous),
 * and the chat always starts with the person's turn, which every provider requires.
 */
export function fitConversation<T extends ConversationMessage>(messages: T[], budget: number): T[] {
  const kept: T[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (kept.length === 0) {
      const content = message.content.length > budget ? message.content.slice(0, budget) : message.content;
      kept.unshift({ ...message, content });
      used += content.length;
      continue;
    }
    if (used + message.content.length > budget) break;
    kept.unshift(message);
    used += message.content.length;
  }
  while (kept.length > 1 && kept[0].role !== "user") kept.shift();
  return kept;
}
