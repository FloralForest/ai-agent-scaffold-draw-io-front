"use client";

import { LogOut, MessagesSquare, Sparkles, Workflow } from "lucide-react";
import { useRef } from "react";
import type { KeyboardEvent } from "react";

export type WorkbenchView = "diagram" | "conversation";
const VIEWS: WorkbenchView[] = ["diagram", "conversation"];

export default function WorkbenchHeader({ view, user, onSelect, onLogout }: {
  view: WorkbenchView;
  user: string;
  onSelect: (view: WorkbenchView) => void;
  onLogout: () => void;
}) {
  const tabsRef = useRef<HTMLDivElement>(null);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = VIEWS.indexOf(view);
    const next = event.key === "Home" ? 0 : event.key === "End" ? VIEWS.length - 1 : event.key === "ArrowRight" ? (current + 1) % VIEWS.length : event.key === "ArrowLeft" ? (current + VIEWS.length - 1) % VIEWS.length : -1;
    if (next < 0) return;
    event.preventDefault();
    onSelect(VIEWS[next]);
    tabsRef.current?.querySelector<HTMLButtonElement>(`#${VIEWS[next]}-tab`)?.focus();
  }

  return (
    <header className="application-header">
      <div className="application-brand"><span className="application-mark"><Sparkles size={21} aria-hidden="true" /></span><span>AI 智能体工作台</span></div>
      <div className="workspace-tabs" role="tablist" aria-label="工作区" ref={tabsRef} onKeyDown={handleKeyDown}>
        <button id="diagram-tab" role="tab" type="button" aria-selected={view === "diagram"} aria-controls="diagram-view" tabIndex={view === "diagram" ? 0 : -1} onClick={() => onSelect("diagram")}><Workflow size={17} aria-hidden="true" />流程图</button>
        <button id="conversation-tab" role="tab" type="button" aria-selected={view === "conversation"} aria-controls="conversation-view" tabIndex={view === "conversation" ? 0 : -1} onClick={() => onSelect("conversation")}><MessagesSquare size={17} aria-hidden="true" />智能体对话</button>
      </div>
      <div className="application-user"><span title={user}>{user}</span><button className="icon-button" type="button" title="退出登录" aria-label="退出登录" onClick={onLogout}><LogOut size={18} /></button></div>
    </header>
  );
}
