"use client";

import ChatPanel from "@/components/ChatPanel";
import { useAgentChat } from "@/hooks/useAgentChat";
import { WORKSPACE_AGENT_IDS } from "@/config/api-config";

/** 从 docs 静态聊天页迁出的独立工作区，不加载旧 HTML，也不依赖它的 CSS/脚本。 */
export default function AgentConversation({ userId, isActive, onExpired }: {
  userId: string;
  isActive: boolean;
  onExpired: () => void;
}) {
  // 独立 hook 即独立 Session。纯聊天模式只展示回复，不解析或覆盖另一页的图表。
  const chatState = useAgentChat(userId, "conversation", onExpired, WORKSPACE_AGENT_IDS.conversation);
  return <ChatPanel variant="standalone" isOpen={isActive} chatState={chatState} />;
}
