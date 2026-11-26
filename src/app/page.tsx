"use client";

import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import ChatPanel from "@/components/ChatPanel";
import DrawioEditor from "@/components/DrawioEditor";
import AgentConversation from "@/components/AgentConversation";
import WorkbenchHeader from "@/components/WorkbenchHeader";
import BookmarkSidebar from "@/components/BookmarkSidebar";
import ResizeDivider from "@/components/ResizeDivider";
import type { WorkbenchView } from "@/components/WorkbenchHeader";
import { useAgentChat } from "@/hooks/useAgentChat";
import { WORKSPACE_AGENT_IDS } from "@/config/api-config";
import type { LoginMarker } from "@/types/api";
import { clearLogin, readLogin } from "@/utils/cookie";

export default function Home() {
  const router = useRouter();
  const [login, setLogin] = useState<LoginMarker | null>(null);
  const [isChatOpen, setIsChatOpen] = useState(true);
  const [bookmarkWidth, setBookmarkWidth] = useState(220);
  const [assistantWidth, setAssistantWidth] = useState(332);
  const [view, setView] = useState<WorkbenchView>("diagram");
  const [hasVisitedConversation, setHasVisitedConversation] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const loggedInUserRef = useRef<string | null>(null);

  const logout = useCallback(() => {
    clearLogin();
    setLogin(null);
    loggedInUserRef.current = null;
    router.replace("/login");
  }, [router]);
  const chatState = useAgentChat(login?.user ?? null, "diagram", logout, WORKSPACE_AGENT_IDS.diagram);

  useEffect(() => {
    function checkLogin() {
      const marker = readLogin();
      if (!marker) { logout(); return; }
      if (loggedInUserRef.current && loggedInUserRef.current !== marker.user) { logout(); return; }
      loggedInUserRef.current = marker.user;
      setLogin((current) => current?.user === marker.user ? current : marker);
    }
    checkLogin();
    window.addEventListener("focus", checkLogin);
    return () => window.removeEventListener("focus", checkLogin);
  }, [logout]);

  function closeChat() {
    setIsChatOpen(false);
    // 收起面板后，键盘焦点返回展开按钮，避免停留在隐藏区域。
    requestAnimationFrame(() => toggleRef.current?.focus());
  }

  function selectView(next: WorkbenchView) {
    setView(next);
    // 第一次进入才初始化聊天；之后只隐藏，保留会话、草稿以及画布 iframe。
    if (next === "conversation") setHasVisitedConversation(true);
  }

  // 验证登录标记之前不挂载编辑器或发接口请求，避免跳转期间继续初始化。
  if (!login) return <main className="page-checking" role="status">正在检查登录状态</main>;

  return (
    <div className="application-shell">
      <WorkbenchHeader view={view} user={login.user} onSelect={selectView} onLogout={logout} />
      <main className="application-content">
        <section id="diagram-view" className="workspace-view" role="tabpanel" aria-labelledby="diagram-tab" inert={view !== "diagram"} data-inactive={view !== "diagram" || undefined}>
          {/* 不把 iframe 的宽度变成 0：draw.io 会在窄宽度下自动收起内部图形栏。 */}
          <div className={`diagram-workspace${isChatOpen ? " is-chat-open" : ""}`}
            style={{ "--bookmark-width": `${bookmarkWidth}px`, "--assistant-width": `${assistantWidth}px` } as CSSProperties}>
            <BookmarkSidebar chatState={chatState} />
            {chatState.bookmarksReady && <ResizeDivider className="bookmark-divider" label="调整绘图书签宽度" paneId="flow-bookmark-pane"
              reserveId="flow-editor" reserve={864} min={172} max={350} initial={220} onResize={setBookmarkWidth} />}
            {chatState.bookmarksReady && <DrawioEditor
              key={chatState.activeBookmarkId}
              diagram={chatState.diagram}
              onDiagramApplied={chatState.markDiagramApplied}
              toolbarActions={
                <button
                  ref={toggleRef}
                  className="icon-button workspace-toggle"
                  type="button"
                  title={isChatOpen ? "收起对话" : "展开对话"}
                  aria-label={isChatOpen ? "收起对话" : "展开对话"}
                  aria-expanded={isChatOpen}
                  aria-controls="agent-chat-panel"
                  onClick={() => setIsChatOpen((current) => !current)}
                >
                  {isChatOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
                  <span>流程助手</span>
                </button>
              }
            />}
            {isChatOpen && chatState.bookmarksReady && <ResizeDivider className="assistant-divider" label="调整流程助手宽度" paneId="agent-chat-panel"
              reserveId="flow-editor" reserve={864} min={280} max={600} initial={332} direction={-1} onResize={setAssistantWidth} />}
            {/* 保持组件挂载，收起只改变可见性，不清空消息或输入草稿。 */}
            <ChatPanel isOpen={isChatOpen} onClose={closeChat} chatState={chatState} appliedDiagramId={chatState.appliedDiagramId} />
          </div>
        </section>
        <section id="conversation-view" className="workspace-view" role="tabpanel" aria-labelledby="conversation-tab" hidden={view !== "conversation"}>
          {hasVisitedConversation && <AgentConversation userId={login.user} isActive={view === "conversation"} onExpired={logout} />}
        </section>
      </main>
    </div>
  );
}
