"use client";

import { ArrowUpLeft, Bot, MessagesSquare, MessageSquarePlus, PanelRightClose, RefreshCw, SendHorizontal, Sparkles, Square, UserRound, Workflow } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, FormEvent, KeyboardEvent } from "react";
import type { AgentChatState } from "@/hooks/useAgentChat";
import ConversationBookmarks from "@/components/ConversationBookmarks";
import ChatProgress from "@/components/ChatProgress";
import ResizeDivider from "@/components/ResizeDivider";

const MAX_LENGTH = 4000;
const INPUT_MAX_HEIGHT = 208;
const DIAGRAM_EXAMPLES = [
  {
    title: "绘制 H5 端登录流程图",
    prompt: "请绘制 H5 端手机号验证码登录流程图，使用中文标注。\n"
      + "1. 用户进入登录页，输入手机号并勾选用户协议与隐私政策。\n"
      + "2. 校验手机号格式和协议勾选状态；未通过时提示原因，留在登录页。\n"
      + "3. 获取短信验证码，展示倒计时；发送失败时提示重试。\n"
      + "4. 用户输入验证码并提交；验证码错误或过期时提示重新输入或获取。\n"
      + "5. 验证成功后创建登录会话，跳转首页；会话过期后返回登录页。\n"
      + "请明确画出成功、失败和重试分支，布局从上到下，尽量避免连线交叉。",
  },
  {
    title: "绘制电商购物流程图",
    prompt: "请绘制电商用户从选购到支付完成的购物流程图，使用中文标注。\n"
      + "1. 用户浏览或搜索商品，进入详情页，选择规格和数量后加入购物车。\n"
      + "2. 在购物车勾选商品并结算；未登录时先登录，再返回结算流程。\n"
      + "3. 填写收货地址，选择配送方式和优惠券，确认订单金额。\n"
      + "4. 提交订单前校验库存和价格；库存不足或价格变化时提示用户重新确认。\n"
      + "5. 创建待支付订单并选择支付方式；支付成功后展示订单详情，进入待发货状态。\n"
      + "6. 支付失败可重新支付，用户取消或超时未支付则关闭订单并释放库存。\n"
      + "请画出关键判断节点和异常分支，布局从上到下，尽量避免连线交叉。",
  },
];

export default function ChatPanel({ isOpen, onClose, chatState, appliedDiagramId = "", variant = "panel" }: {
  isOpen: boolean;
  onClose?: () => void;
  chatState: AgentChatState;
  appliedDiagramId?: string;
  variant?: "panel" | "standalone";
}) {
  const { messages, phase, failure, agents, agentId, listState, listError, send, stop, resetConversation, reloadAgents, draftRevision, execution } = chatState;
  const isReplying = phase !== "idle";
  const canSend = listState === "ready" && !!agentId && !isReplying && chatState.bookmarksReady && !chatState.isApplyingDiagram;
  const [draft, setDraft] = useState("");
  const [sidebarWidth, setSidebarWidth] = useState(252);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const followBottomRef = useRef(true);
  const wasOpenRef = useRef(isOpen);
  const selected = agents.find((agent) => agent.agentId === agentId);
  const standalone = variant === "standalone";
  const prefix = standalone ? "conversation" : "agent";
  const turns = messages.filter((message) => message.role === "user").length;
  const agentName = standalone ? selected?.agentName || "智能体对话" : "流程助手";
  const activeBookmark = chatState.bookmarks.find((bookmark) => bookmark.id === chatState.activeBookmarkId);
  const savedDiagramIds = new Set(!chatState.storageError ? activeBookmark?.messages.filter((message) => message.diagramXml).map((message) => message.id) : []);
  const localHistoryOnly = !!activeBookmark?.messages.length && !activeBookmark.sessionId && !isReplying && !chatState.isApplyingDiagram;

  useEffect(() => { setDraft(""); followBottomRef.current = true; }, [draftRevision]);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) inputRef.current?.focus();
    wasOpenRef.current = isOpen;
    const list = listRef.current;
    // 用户主动往上翻记录时，不因新增回复强行拉回底部。
    if (isOpen && list && followBottomRef.current) list.scrollTop = list.scrollHeight;
  }, [messages, isReplying, isOpen, failure]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input || !isOpen) return;
    function fit() {
      if (!input) return;
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, INPUT_MAX_HEIGHT)}px`;
    }
    fit();
    let previousWidth = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === previousWidth) return;
      previousWidth = input.clientWidth;
      fit();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [draft, isOpen]);

  function newConversation() {
    resetConversation();
    setDraft("");
    followBottomRef.current = true;
    inputRef.current?.focus();
  }

  function sendMessage() {
    const content = draft.trim();
    if (!content || content.length > MAX_LENGTH || !canSend) return;
    followBottomRef.current = true;
    // hook 内另有同步防重标记，避免 React 更新前的快速连续提交。
    void send(content);
    setDraft("");
    inputRef.current?.focus();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendMessage();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // 普通 Enter 保留浏览器换行；仅组合键发送，输入法确认和长按重复事件不能触发提交。
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
      && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) sendMessage();
    }
  }

  function fillExample(prompt: string) {
    // 示例只改草稿，不创建会话、不调用模型；用户可先编辑，再主动发送。
    setDraft(prompt);
    inputRef.current?.focus();
  }

  return (
    <aside id={`${prefix}-chat-panel`} className={`chat-panel${standalone ? " is-standalone" : ""}`} hidden={!isOpen} aria-labelledby={`${prefix}-chat-title`}
      style={standalone ? { "--conversation-sidebar-width": `${sidebarWidth}px` } as CSSProperties : undefined}>
      <header className="chat-header">
        <div className="chat-heading">
          <span className="agent-mark"><Bot size={21} aria-hidden="true" /></span>
          <div className="chat-title-group">
            <h2 id={`${prefix}-chat-title`}>{agentName}</h2>
            {standalone && <span className="conversation-state" role="status">{phase === "creating" ? "正在创建会话" : isReplying ? "正在等待回答" : failure ? "本次请求未完成" : turns ? "当前对话" : "尚未开始对话"}</span>}
          </div>
        </div>
        <div className="chat-header-actions">
          {!standalone && (
            <>
              <button className="icon-button" type="button" title="新建对话" aria-label="新建对话" onClick={newConversation}>
                <MessageSquarePlus size={18} />
              </button>
              <button className="icon-button" type="button" title="收起对话" aria-label="收起对话" onClick={onClose}>
                <PanelRightClose size={18} />
              </button>
            </>
          )}
          {standalone && <MessagesSquare size={20} className="conversation-header-mark" aria-hidden="true" />}
        </div>
      </header>

      <div className="agent-selection" id={`${prefix}-agent-sidebar`}>
        <div className="agent-select-row">
          <span className="agent-select-label">智能体</span>
          {/* 每种模式只绑定一个 Agent，身份信息不是可切换的下拉选项。 */}
          <div className="agent-identity" data-agent-id={selected?.agentId} data-state={listState}>
            <Bot size={16} aria-hidden="true" />
            <span title={selected?.agentName}>{selected?.agentName ?? (listState === "loading" ? "正在加载" : "暂无可用智能体")}</span>
          </div>
          <button className="icon-button" type="button" title="刷新智能体列表" aria-label="刷新智能体列表" disabled={isReplying || listState === "loading"} onClick={reloadAgents}><RefreshCw size={16} /></button>
        </div>
        {listState === "error" || listState === "missing" ? <p className="agent-list-error" role="alert">{listError}</p> : selected?.agentDesc ? <p className="agent-description" title={selected.agentDesc}>{selected.agentDesc}</p> : null}
        {standalone && <>
          <button className="conversation-new" type="button" onClick={newConversation}><MessageSquarePlus size={18} /><span>新建对话</span></button>
          <p className="conversation-count"><MessagesSquare size={16} aria-hidden="true" /><span>{turns ? `当前对话 · ${turns} 条消息` : "尚未开始对话"}</span></p>
          <ConversationBookmarks mode="conversation" chatState={chatState} />
          <div className={`conversation-connection${listState === "error" || listState === "missing" ? " is-error" : ""}`} role="status">{listState === "loading" ? "正在连接" : listState === "error" ? "连接失败" : listState === "missing" ? "未加载指定智能体" : agents.length ? "服务可用" : "暂无智能体"}</div>
        </>}
      </div>

      {standalone && <ResizeDivider className="conversation-divider-handle" label="调整聊天书签宽度"
        paneId="conversation-agent-sidebar" reserveId="conversation-chat-messages" reserve={440}
        min={188} max={420} initial={252} onResize={setSidebarWidth} />}
      <div
        id={`${prefix}-chat-messages`}
        className="chat-messages"
        ref={listRef}
        role="log"
        aria-label="对话记录"
        aria-live="polite"
        aria-relevant="additions"
        tabIndex={0}
        onScroll={() => {
          const list = listRef.current;
          if (list) followBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        }}
      >
        {localHistoryOnly && <p className="session-notice" role="status">当前书签仅恢复了本地记录，继续发送会新建服务端会话，旧消息不会自动补发给模型。</p>}
        {!standalone && <div className="conversation-divider"><span>当前对话</span></div>}
        {standalone && !turns && <div className="conversation-empty"><Sparkles size={32} aria-hidden="true" /><h3>今天想聊些什么？</h3><p>{agentId ? "开始你的第一条消息。" : "请选择一个可用智能体。"}</p></div>}
        {messages.filter((message) => !standalone || message.id !== "welcome").map((message) => (
          <article className={`chat-message message-${message.role}`} key={message.id} aria-label={message.role === "user" ? "用户消息" : "智能体回复"}>
            <div className="message-meta">
              {message.role === "agent" ? <Bot size={15} aria-hidden="true" /> : <UserRound size={15} aria-hidden="true" />}
              <span>{message.role === "user" ? "你" : agentName}</span>
              {message.time && <time>{message.time}</time>}
            </div>
            <div className="message-bubble">
              {message.diagramXml ? (
                <>
                  <p className="diagram-message-status">{appliedDiagramId === message.id ? "图表已加载到画布。" : savedDiagramIds.has(message.id) ? "图表已保存。" : "图表已生成，等待画布加载。"}</p>
                  <details className="diagram-source"><summary>图表 XML</summary><pre>{message.diagramXml}</pre></details>
                </>
              ) : message.content}
            </div>
            {message.diagramError && <p className="diagram-warning" role="alert">{message.diagramError}</p>}
            {failure?.messageId === message.id && (
              <div className="message-failure" role="alert">
                <p>{failure.message}</p>
                <p className="retry-boundary">重试可能再次消耗模型额度或执行工具。</p>
                <button className="text-button" type="button" disabled={!canSend} onClick={() => void send(failure.content, failure.messageId)}><RefreshCw size={14} />重试本条</button>
              </div>
            )}
          </article>
        ))}
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        {execution && <ChatProgress key={execution.startedAt} execution={execution} creating={phase === "creating"} rendering={chatState.isApplyingDiagram} />}
        {!standalone && turns === 0 && !isReplying && (
          <div className="composer-suggestions" role="group" aria-label="绘图示例">
            {DIAGRAM_EXAMPLES.map((example) => (
              <button className="composer-suggestion" type="button" key={example.title}
                title={`填入示例：${example.title}`} onClick={() => fillExample(example.prompt)}>
                <Workflow size={16} aria-hidden="true" />
                <span>{example.title}</span>
                <ArrowUpLeft size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        <div className="composer-input">
          <textarea
            ref={inputRef}
            aria-label="输入消息"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            placeholder={standalone ? "输入你的问题…" : "描述你的流程或问题…"}
            value={draft}
            rows={4}
            maxLength={MAX_LENGTH}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="composer-toolbar">
            <span className="character-count" aria-label={`已输入 ${draft.length} 字，最多 ${MAX_LENGTH} 字`}>{draft.length} / {MAX_LENGTH}</span>
            {isReplying ? (
              <button className="send-button is-stopping" type="button" aria-label="停止等待" title="停止等待（不保证服务端取消）" onClick={stop}>
                <Square size={16} fill="currentColor" />
              </button>
            ) : (
              <button className="send-button" type="submit" aria-label="发送消息" title="发送消息（Ctrl / Command + Enter）" disabled={!draft.trim() || !canSend}>
                <SendHorizontal size={19} />
              </button>
            )}
          </div>
        </div>
        <p className="composer-notice">回答来自所选智能体 · 请核对重要信息</p>
      </form>
    </aside>
  );
}
