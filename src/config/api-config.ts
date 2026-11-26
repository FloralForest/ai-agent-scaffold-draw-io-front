/**
 * 所有后端地址集中在这里。根地址不包含 /api/v1，也不要填写模型 API 地址。
 * 本地联调：IDEA 启动 Java Application（dev 默认 8091），再启动本前端，访问 /login。
 * 演示账号 admin/admin 只用于页面跳转；真正聊天会使用后端配置的模型 Key 并消耗其额度。
 * 不要把模型 Key 或 MCP AK 填进前端；前后端分离时需保持后端跨域允许当前页面来源。
 */
export const API_CONFIG = {
  baseUrl: "http://127.0.0.1:8091",
  timeoutMs: 180_000,
  // 绘图要等待多个模型步骤完成，单独延长等待时间，不影响普通聊天或会话创建。
  diagramChatTimeoutMs: 15 * 60_000,
  paths: {
    agents: "/api/v1/query_ai_agent_config_list",
    createSession: "/api/v1/create_session",
    chat: "/api/v1/chat",
    chatProgress: "/api/v1/chat_progress",
    chatStream: "/api/v1/chat_stream",
  },
} as const;

/** 页面与 Agent 明确绑定；缺少指定编号时禁止回退到列表中的其他智能体。 */
export const WORKSPACE_AGENT_IDS = {
  diagram: "100004",
  conversation: "100003",
} as const;

export function apiUrl(path: string) {
  return `${API_CONFIG.baseUrl.replace(/\/+$/, "")}${path}`;
}
