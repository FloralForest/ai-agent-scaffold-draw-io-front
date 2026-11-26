"use client";

import dynamic from "next/dynamic";
import { Workflow } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { DrawIoEmbedRef, EventExport, EventLoad, UrlParameters } from "react-drawio";
import type { DiagramUpdate } from "@/types/api";

// 编辑器依赖浏览器的 iframe 和 postMessage，不在服务端渲染。
const DrawIoEmbed = dynamic(
  () => import("react-drawio").then((module) => module.DrawIoEmbed),
  { ssr: false },
);

const EDITOR_ORIGIN = "https://embed.diagrams.net";
const EDITOR_EVENTS = new Set([
  "init", "load", "configure", "autosave", "save", "exit", "export",
  "draft", "merge", "prompt", "template",
]);
const URL_PARAMETERS: UrlParameters = {
  ui: "kennedy",
  lang: "zh",
  dark: false,
  spin: true,
  libraries: true,
  noExitBtn: true,
  saveAndExit: false,
};

// 示例是标准 draw.io XML，节点和连线都能在画布中继续编辑。
const INITIAL_DIAGRAM = `<mxfile host="app.diagrams.net">
  <diagram id="example" name="流程图">
    <mxGraphModel grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" pageWidth="1169" pageHeight="827">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="start" value="开始" style="ellipse;whiteSpace=wrap;html=1;fillColor=#e8f3ed;strokeColor=#46916b;fontSize=15;" vertex="1" parent="1">
          <mxGeometry x="100" y="160" width="100" height="60" as="geometry" />
        </mxCell>
        <mxCell id="task" value="处理任务" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#eaf1fb;strokeColor=#5f83b8;fontSize=15;" vertex="1" parent="1">
          <mxGeometry x="280" y="160" width="160" height="60" as="geometry" />
        </mxCell>
        <mxCell id="end" value="完成" style="ellipse;whiteSpace=wrap;html=1;fillColor=#f3f4f6;strokeColor=#8a929e;fontSize=15;" vertex="1" parent="1">
          <mxGeometry x="520" y="160" width="100" height="60" as="geometry" />
        </mxCell>
        <mxCell id="first-edge" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;strokeColor=#637083;" edge="1" parent="1" source="start" target="task">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="second-edge" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;strokeColor=#637083;" edge="1" parent="1" source="task" target="end">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

export default function DrawioEditor({ toolbarActions, diagram, onDiagramApplied }: {
  toolbarActions?: ReactNode;
  diagram?: DiagramUpdate | null;
  onDiagramApplied?: (diagram: DiagramUpdate) => void;
}) {
  const hostRef = useRef<HTMLElement>(null);
  const editorRef = useRef<DrawIoEmbedRef>(null);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [notice, setNotice] = useState("");
  const [exportError, setExportError] = useState("");
  const [sourceXml, setSourceXml] = useState(diagram?.xml ?? INITIAL_DIAGRAM);
  const latestXmlRef = useRef(diagram?.xml ?? INITIAL_DIAGRAM);
  const loadingDiagramRef = useRef<DiagramUpdate | null>(null);
  const sourceXmlRef = useRef(diagram?.xml ?? INITIAL_DIAGRAM);

  useEffect(() => {
    if (!diagram) return;
    loadingDiagramRef.current = diagram;
    setPhase("loading");
    latestXmlRef.current = diagram.xml;
    // 修改 xml 属性触发组件的 load 协议，不重建 iframe，也不把模型文本当 HTML。
    setSourceXml(diagram.xml);
    // 相同 XML 的第二次回答也要发起 load，不能因 React 字符串未变化而漏掉加载确认。
    if (sourceXmlRef.current === diagram.xml) editorRef.current?.load({ xml: diagram.xml, autosave: true });
    sourceXmlRef.current = diagram.xml;
    setNotice("正在加载图表");
  }, [diagram]);

  function handleLoad(event: EventLoad) {
    if ("error" in event && event.error) {
      setPhase("error");
      setNotice("图表加载失败");
      setExportError("编辑器未能加载图表，请检查返回的 XML。");
      return;
    }
    const pending = loadingDiagramRef.current;
    if (pending && event.xml !== pending.xml) return;
    setPhase("ready");
    setExportError("");
    // 只有编辑器确认当前 XML 已加载，聊天消息才显示已加载，而不是收到响应就当成功。
    if (pending && event.xml === pending.xml) {
      onDiagramApplied?.(pending);
      setNotice("图表已加载");
      loadingDiagramRef.current = null;
    }
  }

  useEffect(() => {
    // 1.0.7 的来源判断较宽松；只放行当前编辑器窗口、精确域名的协议消息。
    function guardEditorMessage(event: MessageEvent) {
      if (typeof event.data !== "string") return;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object" || !("event" in payload)) return;
      if (typeof payload.event !== "string" || !EDITOR_EVENTS.has(payload.event)) return;
      const iframe = hostRef.current?.querySelector("iframe");
      if (event.origin !== EDITOR_ORIGIN || event.source !== iframe?.contentWindow) {
        event.stopImmediatePropagation();
      }
    }
    window.addEventListener("message", guardEditorMessage, true);
    return () => window.removeEventListener("message", guardEditorMessage, true);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPhase((current) => current === "loading" ? "error" : current);
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [attempt, diagram]);

  function downloadDiagram(event: EventExport) {
    // xmlsvg 导出是带图形源数据的 SVG data URL，不是原始 XML 字符串。
    if (!event.data?.startsWith("data:image/svg+xml")) {
      setExportError("未收到有效的 SVG 导出数据，请重新保存。");
      return;
    }
    const link = document.createElement("a");
    link.href = event.data;
    link.download = "流程图.drawio.svg";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setExportError("");
    setNotice("已导出 SVG");
  }

  return (
    <section id="flow-editor" className="diagram-area" aria-label="流程画布">
      <header className="workspace-header">
        <div className="workspace-brand">
          <Workflow size={21} aria-hidden="true" />
          <h1>流程图工作台</h1>
        </div>
        <div className="workspace-actions">
          <span className="workspace-status" data-phase={phase} role="status" aria-live="polite">
            {phase === "loading" ? "正在连接" : phase === "error" ? "未连接" : notice || "就绪"}
          </span>
          {toolbarActions}
        </div>
      </header>
      {exportError && <p className="export-error" role="alert">{exportError}</p>}
      <section className="editor-host" aria-label="draw.io 流程图编辑器" ref={hostRef}>
        <DrawIoEmbed
          ref={editorRef}
          key={attempt}
          baseUrl={EDITOR_ORIGIN}
          xml={sourceXml}
          autosave
          urlParameters={URL_PARAMETERS}
          exportFormat="xmlsvg"
          onLoad={handleLoad}
          onAutoSave={(event) => {
            // 新图加载途中可能迟到一条旧画布 autosave，不能让它改变重连时要加载的目标。
            if (!loadingDiagramRef.current) latestXmlRef.current = event.xml;
          }}
          onExport={downloadDiagram}
        />
        {phase !== "ready" && (
          <div className="editor-state" role="status">
            <h2>{phase === "loading" ? "正在加载画布" : "暂时无法连接编辑器"}</h2>
            {phase === "error" && (
              <>
                <p>请检查到 embed.diagrams.net 的网络连接。</p>
                <button type="button" onClick={() => {
                  setPhase("loading");
                  setSourceXml(loadingDiagramRef.current?.xml ?? latestXmlRef.current);
                  setAttempt((value) => value + 1);
                }}>重新连接</button>
              </>
            )}
          </div>
        )}
      </section>
    </section>
  );
}
