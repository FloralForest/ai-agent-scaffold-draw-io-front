/**
 * 正式前端回归：先启动当前前端，再运行 node --test src/tests/agent-workbench.test.mjs。
 * WORKBENCH_URL 可指定前端地址；PLAYWRIGHT_MODULE 可指定已有 Playwright 模块路径。
 * 所有后端请求和 draw.io iframe 均使用协议替身，不访问真实模型、不消耗额度。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const BASE_URL = process.env.WORKBENCH_URL || "http://127.0.0.1:3000";
const ORIGIN = new URL(BASE_URL).origin;
const XML = '<mxfile><diagram name="审批"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="task" value="审批" vertex="1" parent="1"><mxGeometry x="80" y="80" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>';
const AGENTS = [
  { agentId: "100004", agentName: "流程图智能体", agentDesc: "生成流程图" },
  { agentId: "9007199254740993123", agentName: "另一个智能体", agentDesc: "编号按字符串保留" },
  { agentId: "100003", agentName: "聊天智能体", agentDesc: "普通聊天" },
];
let browser;

before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
});
after(async () => { await browser?.close(); });

async function setup(options = {}) {
  const context = await browser.newContext({ viewport: options.viewport || { width: 1440, height: 960 } });
  const calls = [];
  const errors = [];
  if (options.initScript) await context.addInitScript(options.initScript);
  let sessions = 0;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
  await context.route("**/api/v1/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return; }
    const transportPath = new URL(request.url()).pathname;
    const progress = transportPath.endsWith("/chat_progress");
    // 沿用业务用例的聊天夹具；请求仍只允许走实际的进度接口。
    const call = { path: progress ? "/api/v1/chat" : transportPath, transportPath, body: request.postDataJSON(), headers: request.headers(), method: request.method() };
    calls.push(call);
    if (progress && call.headers.accept !== "application/x-ndjson") {
      // 模拟 Spring 的 produces 协商失败；不能让测试替身掩盖真实接口的 406。
      await route.fulfill({ status: 406 });
      return;
    }
    let result;
    if (call.path.endsWith("query_ai_agent_config_list")) result = options.list ? await options.list(call) : { code: "0000", info: "成功", data: AGENTS };
    else if (call.path.endsWith("create_session")) result = options.session ? await options.session(call) : { code: "0000", info: "成功", data: { sessionId: `server-session-${++sessions}` } };
    else if (progress) result = options.chat ? await options.chat(call) : { code: "0000", info: "成功", data: { content: XML } };
    else throw new Error(`未预期的接口：${call.path}`);
    if (result?.abort) { await route.abort(); return; }
    if (progress && !result.raw && !result.status) {
      const events = result.code === "0000"
        ? [{ kind: "accepted" }, { kind: "result", content: result.data?.content }]
        : [{ kind: "error", code: result.info?.includes("会话不存在") ? "session_expired" : "execution_failed" }];
      await route.fulfill({ status: 200, headers: cors, contentType: "application/x-ndjson; charset=UTF-8", body: events.map((event) => JSON.stringify(event)).join("\n") + "\n" }).catch(() => {});
      return;
    }
    await route.fulfill({ status: result.status || 200, headers: cors, contentType: result.raw ? "text/html" : "application/json", body: result.raw || JSON.stringify(result) }).catch(() => {});
  });
  await context.route("https://embed.diagrams.net/**", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><body>draw.io 协议测试替身<script>
      window.loads=[]; window.ackLoads=${options.editorAck !== false};
      addEventListener('message',e=>{
        if(e.origin!==${JSON.stringify(ORIGIN)}) return;
        const m=JSON.parse(e.data);
        if(m.action==='load') {
          window.loads.push(m.xml); window.currentXml=m.xml;
          if(window.ackLoads) parent.postMessage(JSON.stringify({event:'load',xml:m.xml}),${JSON.stringify(ORIGIN)});
        }
      });
      setTimeout(()=>parent.postMessage(JSON.stringify({event:'init'}),${JSON.stringify(ORIGIN)}),200);
    </script></body></html>`,
  }));
  if (options.login !== false) await context.addCookies([{ name: "ai_agent_login", value: encodeURIComponent(JSON.stringify({ user: "admin", ts: Date.now() })), url: BASE_URL }]);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page, calls, errors, async close() { assert.deepEqual(errors, []); await context.close(); } };
}

async function ready(page) {
  await page.goto(BASE_URL);
  await agentReady(page, "100004");
}
function agentReady(root, id) {
  return root.locator(`.agent-identity[data-agent-id="${id}"][data-state="ready"]`).waitFor();
}
async function send(page, text) {
  await page.getByRole("textbox", { name: "输入消息" }).fill(text);
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
}
async function diagramLoaded(page, count = 1) {
  await page.waitForFunction((expected) => document.querySelectorAll(".diagram-source").length === expected, count);
  await page.getByText("图表已加载到画布。", { exact: true }).waitFor();
}

const ARCHIVE_KEYS = {
  diagram: "ai-agent-workspace:v1:admin:diagram:100004",
  conversation: "ai-agent-workspace:v1:admin:conversation:100003",
};
async function localArchive(page, mode = "diagram") {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), ARCHIVE_KEYS[mode]);
}
function bookmarkItem(view, id) { return view.locator(`.bookmark-item[data-bookmark-id="${id}"]`); }
function editorFrame(page) { return page.frames().find((frame) => frame.url().startsWith("https://embed.diagrams.net")); }
async function editorEvent(page, event) {
  await editorFrame(page).evaluate(({ event, origin }) => parent.postMessage(JSON.stringify(event), origin), { event, origin: ORIGIN });
}

test("真实进度消息驱动页面：计时、并行检查、最终渲染；不把进度或内部文字存入书签", async () => {
  const app = await setup({ initScript: () => {
    const fetchOriginal = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).endsWith("/api/v1/chat_progress")) return fetchOriginal(url, options);
      window.progressCalls = (window.progressCalls || 0) + 1;
      const stream = new ReadableStream({
        start(writer) {
          window.pushProgress = (event) => writer.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
          window.finishProgress = () => writer.close();
        },
      });
      return Promise.resolve(new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } }));
    };
  } });
  try {
    await ready(app.page);
    await send(app.page, "测试进度流程");
    await app.page.waitForFunction(() => !!window.pushProgress);
    const detail = app.page.locator(".run-progress");
    await detail.getByText("等待后端接收", { exact: true }).waitFor();
    await app.page.evaluate(() => {
      window.pushProgress({ kind: "accepted" });
      window.pushProgress({ kind: "stage", id: 1, stage: "plan", status: "running", thought: "内部推理不可见" });
    });
    await detail.locator(".run-stage-current").getByText("分析需求", { exact: true }).waitFor();
    await detail.getByText(/已等待 [1-9]\d* 秒/).waitFor();
    assert.equal(await detail.getByText("内部推理不可见").count(), 0);
    assert.equal((await localArchive(app.page)).bookmarks[0].messages.length, 0);
    await app.page.evaluate(() => {
      window.pushProgress({ kind: "stage", id: 1, stage: "plan", status: "finished" });
      window.pushProgress({ kind: "stage", id: 2, stage: "logic-review", status: "running" });
      window.pushProgress({ kind: "stage", id: 3, stage: "layout-review", status: "running" });
    });
    await detail.getByText("检查业务逻辑、检查图表布局", { exact: true }).waitFor();
    await app.page.setViewportSize({ width: 320, height: 700 });
    const bounds = await detail.evaluate((element) => ({
      stage: element.querySelector(".run-stage-current").getBoundingClientRect().top,
      send: document.querySelector(".send-button").getBoundingClientRect().bottom,
      viewport: innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth,
    }));
    assert(bounds.stage >= 0 && bounds.send <= bounds.viewport && !bounds.overflow, JSON.stringify(bounds));
    await app.page.evaluate((xml) => {
      window.pushProgress({ kind: "stage", id: 2, stage: "logic-review", status: "finished" });
      window.pushProgress({ kind: "stage", id: 3, stage: "layout-review", status: "finished" });
      window.pushProgress({ kind: "result", content: xml });
      window.finishProgress();
    }, XML);
    await diagramLoaded(app.page);
    assert.equal(await app.page.evaluate(() => window.progressCalls), 1);
    assert.equal((await localArchive(app.page)).bookmarks[0].diagram.xml, XML);
    assert.doesNotMatch(JSON.stringify(await localArchive(app.page)), /内部推理|logic-review/);
    assert.equal(await detail.getAttribute("open"), null);
    await detail.locator("summary").click();
    await detail.getByText("执行完成", { exact: true }).waitFor();
  } finally { await app.close(); }
});

test("无登录标记及损坏、过期标记：跳转登录，不请求 Agent 接口", async () => {
  for (const marker of [null, "%broken", { user: "admin", ts: Date.now() - 8 * 86400000 }, { user: "admin", ts: Date.now() + 86400000 }]) {
    const app = await setup({ login: false });
    try {
      if (marker !== null) await app.context.addCookies([{ name: "ai_agent_login", value: typeof marker === "string" ? marker : encodeURIComponent(JSON.stringify(marker)), url: BASE_URL }]);
      await app.page.goto(BASE_URL);
      await app.page.waitForURL("**/login");
      await app.page.getByRole("button", { name: "登录", exact: true }).waitFor();
      assert.equal(app.calls.length, 0);
    } finally { await app.close(); }
  }
});

test("演示登录、Cookie 最小字段和退出；不清理其他本地数据", async () => {
  const app = await setup({ login: false });
  try {
    await app.page.goto(`${BASE_URL}/login`);
    await app.page.getByLabel("账号", { exact: true }).fill("admin");
    await app.page.getByLabel("密码", { exact: true }).fill("wrong");
    await app.page.getByRole("button", { name: "登录", exact: true }).click();
    await app.page.getByText("账号或密码错误。", { exact: true }).waitFor();
    assert.equal(app.calls.length, 0);
    await app.page.getByLabel("密码", { exact: true }).fill("admin");
    await app.page.getByRole("button", { name: "登录", exact: true }).click();
    await app.page.waitForURL(BASE_URL + "/");
    const cookie = (await app.context.cookies()).find((item) => item.name === "ai_agent_login");
    assert.deepEqual(Object.keys(JSON.parse(decodeURIComponent(cookie.value))).sort(), ["ts", "user"]);
    await app.page.evaluate(() => { document.cookie = "unrelated=keep; Path=/"; localStorage.setItem("unrelated", "keep"); });
    await app.page.getByRole("button", { name: "退出登录", exact: true }).click();
    await app.page.waitForURL("**/login");
    assert(!(await app.context.cookies()).some((item) => item.name === "ai_agent_login"));
    assert((await app.context.cookies()).some((item) => item.name === "unrelated"));
    assert.equal(await app.page.evaluate(() => localStorage.getItem("unrelated")), "keep");
  } finally { await app.close(); }
});

test("截图版登录：本地预览、填入演示账号、密码显隐和手机表单", async () => {
  for (const [width, height] of [[1440, 900], [390, 844], [320, 700]]) {
    const app = await setup({ login: false, viewport: { width, height } });
    try {
      await app.page.goto(`${BASE_URL}/login`);
      await app.page.getByRole("heading", { name: "登录工作台", exact: true }).waitFor();
      assert.equal(app.calls.length, 0);
      if (width === 1440) {
        await app.page.waitForFunction(() => { const image = document.querySelector(".login-visual img"); return image?.complete && image.naturalWidth > 0; });
      } else assert(await app.page.locator(".login-visual").isHidden());
      await app.page.getByRole("button", { name: "登录", exact: true }).click();
      await app.page.getByText("请输入账号和密码。", { exact: true }).waitFor();
      assert.equal(await app.page.getByLabel("账号", { exact: true }).getAttribute("aria-invalid"), "true");
      await app.page.getByRole("button", { name: "填入演示账号", exact: true }).click();
      assert.equal(await app.page.getByLabel("账号", { exact: true }).inputValue(), "admin");
      assert.equal(await app.page.getByLabel("密码", { exact: true }).inputValue(), "admin");
      await app.page.getByRole("button", { name: "显示密码", exact: true }).click();
      assert.equal(await app.page.getByLabel("密码", { exact: true }).getAttribute("type"), "text");
      await app.page.getByRole("button", { name: "隐藏密码", exact: true }).click();
      assert.equal(await app.page.getByLabel("密码", { exact: true }).getAttribute("type"), "password");
      const form = await app.page.locator(".login-form").evaluate((element) => ({ right: element.getBoundingClientRect().right, width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
      assert(form.right <= width && form.scrollWidth <= width);
      await app.page.getByRole("button", { name: "登录", exact: true }).click();
      await app.page.waitForURL(BASE_URL + "/");
      await app.page.getByRole("tab", { name: "智能体对话", exact: true }).waitFor();
      const workspace = await app.page.evaluate(() => ({ top: document.querySelector(".application-header").getBoundingClientRect().top, display: getComputedStyle(document.querySelector(".application-shell")).display, scrollHeight: document.documentElement.scrollHeight, height: innerHeight }));
      assert.equal(workspace.display, "flex");
      assert.equal(workspace.top, 0);
      assert(workspace.scrollHeight <= workspace.height);
    } finally { await app.close(); }
  }
});

test("有效登录标记允许直接进入；退出后重新显示登录表单", async () => {
  const app = await setup();
  try {
    await app.page.goto(`${BASE_URL}/login`);
    await app.page.waitForURL(BASE_URL + "/");
    await app.page.getByRole("button", { name: "退出登录", exact: true }).click();
    await app.page.waitForURL("**/login");
    await app.page.getByRole("heading", { name: "登录工作台", exact: true }).waitFor();
    assert(!(await app.context.cookies()).some((cookie) => cookie.name === "ai_agent_login"));
    await app.page.goto(BASE_URL);
    await app.page.waitForURL("**/login");
  } finally { await app.close(); }
});

test("先创建服务端 Session、连续对话复用；同一 XML 再次返回也加载；新建独立 Session", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    await send(app.page, "绘制审批流程");
    await diagramLoaded(app.page);
    await send(app.page, "把审批改为两级");
    await diagramLoaded(app.page, 2);
    let chatCalls = app.calls.filter((call) => call.path.endsWith("/chat"));
    assert.deepEqual(chatCalls.map((call) => call.body.sessionId), ["server-session-1", "server-session-1"]);
    assert.equal(app.calls.filter((call) => call.path.endsWith("create_session")).length, 1);
    assert.deepEqual(Object.keys(chatCalls[0].body).sort(), ["agentId", "message", "sessionId", "userId"]);
    assert.equal(chatCalls[0].body.userId, "admin");
    assert(app.calls.findIndex((call) => call.path.endsWith("create_session")) < app.calls.findIndex((call) => call.path.endsWith("/chat")));
    const frame = app.page.frames().find((item) => item.url().startsWith("https://embed.diagrams.net"));
    assert.equal(await frame.evaluate(() => window.loads.filter((xml) => xml.includes('name="审批"')).length), 2);
    assert.equal(await frame.evaluate(() => window.currentXml), XML);
    assert.equal(await app.page.locator("#agent-agent-sidebar .agent-identity").getAttribute("data-agent-id"), "100004");
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await send(app.page, "新建绘图会话");
    await diagramLoaded(app.page);
    chatCalls = app.calls.filter((call) => call.path.endsWith("/chat"));
    assert.equal(chatCalls[2].body.agentId, "100004");
    assert.equal(chatCalls[2].body.sessionId, "server-session-2");
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await send(app.page, "新对话绘图");
    await diagramLoaded(app.page);
    assert.equal(app.calls.filter((call) => call.path.endsWith("/chat"))[3].body.sessionId, "server-session-3");
    assert(app.calls.every((call) => !call.headers.authorization && !call.headers.cookie));
  } finally { await app.close(); }
});

test("快速重复提交只发一次；停止后手动重试不重复用户消息", async () => {
  let attempts = 0;
  const app = await setup({ chat: async () => { attempts++; await new Promise((resolve) => setTimeout(resolve, attempts === 1 ? 500 : 20)); return { code: "0000", data: { content: XML } }; } });
  try {
    await ready(app.page);
    await app.page.getByRole("textbox", { name: "输入消息" }).fill("生成图表");
    await app.page.locator(".chat-composer").evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
    await app.page.getByRole("status", { name: "智能体正在回复", exact: true }).waitFor();
    assert.equal(app.calls.filter((call) => call.path.endsWith("/chat")).length, 1);
    await app.page.getByRole("button", { name: "停止等待", exact: true }).click();
    await app.page.getByRole("button", { name: "重试本条", exact: true }).waitFor();
    assert.equal(await app.page.locator(".message-user").count(), 1);
    await app.page.getByRole("button", { name: "重试本条", exact: true }).click();
    await diagramLoaded(app.page);
    assert.equal(await app.page.locator(".message-user").count(), 1);
    assert.equal(app.calls.filter((call) => call.path.endsWith("create_session")).length, 2);
  } finally { await app.close(); }
});

test("收到真实 HTTP 进度后停止，不弹运行时异常也不自动重发", async () => {
  let calls = 0;
  // 保持 NDJSON 连接打开，覆盖 Chrome 在读取真实响应体时的停止操作。
  const server = createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", ORIGIN);
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
    calls++;
    request.resume();
    response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=UTF-8" });
    response.write('{"kind":"accepted"}\n{"kind":"stage","id":1,"stage":"draft","status":"running"}\n');
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  try {
    const app = await setup();
    try {
      await app.page.addInitScript((fixtureUrl) => {
        const fetchOriginal = window.fetch.bind(window);
        window.fetch = (url, options) => fetchOriginal(
          String(url).endsWith("/api/v1/chat_progress") ? fixtureUrl : url, options,
        );
      }, `http://127.0.0.1:${server.address().port}/progress`);
      await ready(app.page);
      await send(app.page, "中途停止测试");
      await app.page.locator(".run-stage-current").getByText("生成图表初稿", { exact: true }).waitFor();
      await app.page.getByRole("button", { name: "停止等待", exact: true }).click();
      await app.page.getByText("已停止等待。服务端可能仍在执行。", { exact: true }).waitFor();
      assert.equal(calls, 1);
      assert.equal(await app.page.locator(".diagram-source").count(), 0);
    } finally { await app.close(); }
  } finally {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  }
});

test("空列表、业务失败、HTTP 失败、非法 JSON 和字段缺失不当成成功", async () => {
  for (const payload of [
    { code: "0000", data: [] },
    { code: "0001", info: "列表读取失败" },
    { status: 500, raw: "error" },
    { raw: "not json" },
    { data: AGENTS },
    { code: "0000", data: [{ agentId: 123, agentName: "错误编号" }] },
  ]) {
    const app = await setup({ list: async () => payload });
    try {
      await app.page.goto(BASE_URL);
      await app.page.locator(".agent-list-error").waitFor();
      await app.page.getByRole("textbox", { name: "输入消息" }).fill("不应发送");
      assert(await app.page.getByRole("button", { name: "发送消息", exact: true }).isDisabled());
      assert.equal(app.calls.filter((call) => call.path.endsWith("create_session")).length, 0);
    } finally { await app.close(); }
  }
});

test("创建会话缺少 SessionID 时不能继续聊天", async () => {
  const app = await setup({ session: async () => ({ code: "0000", data: {} }) });
  try {
    await ready(app.page);
    await send(app.page, "不应进入聊天接口");
    await app.page.getByText("服务未返回有效的 SessionID。", { exact: true }).waitFor();
    assert.equal(app.calls.filter((call) => call.path.endsWith("/chat")).length, 0);
  } finally { await app.close(); }
});

test("指定 Agent 消失时不回退，刷新恢复后使用新 Session", async () => {
  let listCalls = 0;
  const app = await setup({ list: async () => ({ code: "0000", data: ++listCalls === 2 ? [AGENTS[1], AGENTS[2]] : AGENTS }) });
  try {
    await ready(app.page);
    await send(app.page, "第一个智能体的会话");
    await diagramLoaded(app.page);
    await app.page.getByRole("button", { name: "刷新智能体列表", exact: true }).click();
    await app.page.locator(".agent-list-error").filter({ hasText: "100004" }).waitFor();
    assert.equal(await app.page.locator("#agent-agent-sidebar .agent-identity").getAttribute("data-agent-id"), null);
    await app.page.getByRole("textbox", { name: "输入消息" }).fill("必须重新选择");
    assert(await app.page.getByRole("button", { name: "发送消息", exact: true }).isDisabled());
    await app.page.getByRole("button", { name: "刷新智能体列表", exact: true }).click();
    await agentReady(app.page, "100004");
    await send(app.page, "恢复指定智能体后的会话");
    await diagramLoaded(app.page, 2);
    const requests = app.calls.filter((call) => call.path.endsWith("/chat"));
    assert.equal(requests[1].body.sessionId, "server-session-2");
    assert.equal(requests[1].body.agentId, "100004");
  } finally { await app.close(); }
});

test("普通文本安全显示；无效 XML 保留旧画布；失败不自动重发", async () => {
  const replies = [XML, "<img src=x onerror=alert(1)>", "<mxfile><diagram>", "```xml\n" + XML + "\n```"];
  let step = 0;
  const app = await setup({ chat: async () => step < replies.length ? { code: "0000", data: { content: replies[step++] } } : { code: "0001", info: "测试业务失败" } });
  try {
    await ready(app.page);
    await send(app.page, "有效图表");
    await diagramLoaded(app.page);
    const frame = app.page.frames().find((item) => item.url().startsWith("https://embed.diagrams.net"));
    await send(app.page, "普通文本");
    await app.page.getByText(replies[1], { exact: true }).waitFor();
    assert.equal(await app.page.locator(".message-bubble img").count(), 0);
    await send(app.page, "错误图表");
    await app.page.locator(".diagram-warning").waitFor();
    assert.equal(await frame.evaluate(() => window.currentXml), XML);
    await send(app.page, "带围栏 XML");
    await diagramLoaded(app.page, 2);
    await send(app.page, "失败请求");
    await app.page.getByRole("button", { name: "重试本条", exact: true }).waitFor();
    await app.page.waitForTimeout(300);
    assert.equal(app.calls.filter((call) => call.path.endsWith("/chat")).length, 5);
  } finally { await app.close(); }
});

test("绘图 JSON：补充问题显示在 Agent 侧，同一 Session 补充后才加载图表", async () => {
  const question = "需要几个审批节点？";
  let step = 0;
  const app = await setup({ chat: async () => ({ code: "0000", data: { content: JSON.stringify(++step === 1
    ? { type: "user", content: question, internal: "不应展示的内部字段" }
    : { type: "drawio", content: XML }) } }) });
  try {
    await ready(app.page);
    await send(app.page, "帮我画审批图");
    await app.page.locator(".message-agent").getByText(question, { exact: true }).waitFor();
    assert.equal(await app.page.locator(".message-user").count(), 1);
    assert.equal(await app.page.locator(".diagram-source").count(), 0);
    assert.equal(await app.page.getByText("不应展示的内部字段").count(), 0);
    await send(app.page, "一个审批节点");
    await diagramLoaded(app.page);
    const chats = app.calls.filter((call) => call.path.endsWith("/chat"));
    assert.equal(chats[0].body.sessionId, chats[1].body.sessionId);
  } finally { await app.close(); }
});

test("绘图 JSON：user 中的 XML 不渲染；错误类型、损坏 JSON/XML 保留画布", async () => {
  const replies = [
    JSON.stringify({ type: "drawio", content: XML }),
    JSON.stringify({ type: "user", content: XML }),
    JSON.stringify({ type: "unknown", content: XML }),
    '{"type":"drawio","content":',
    JSON.stringify({ type: "drawio", content: "不是 XML" }),
    JSON.stringify({ type: "drawio", content: "<mxfile><diagram>" }),
    JSON.stringify({ type: "drawio", content: 1 }),
    JSON.stringify([{ type: "drawio", content: XML }]),
    "```json\n" + JSON.stringify({ type: "drawio", content: XML }) + "\n```",
  ];
  let step = 0;
  const app = await setup({ chat: async () => ({ code: "0000", data: { content: replies[step++] } }) });
  try {
    await ready(app.page);
    await send(app.page, "有效 JSON 图表");
    await diagramLoaded(app.page);
    const frame = app.page.frames().find((item) => item.url().startsWith("https://embed.diagrams.net"));
    const loads = await frame.evaluate(() => window.loads.length);
    await send(app.page, "补充问题含 XML 示例");
    await app.page.locator(".message-agent").last().getByText(XML, { exact: true }).waitFor();
    for (let index = 2; index < replies.length - 1; index++) {
      await send(app.page, `错误回复 ${index}`);
      await app.page.waitForFunction((count) => document.querySelectorAll(".diagram-warning").length === count, index - 1);
      assert.equal(await frame.evaluate(() => window.loads.length), loads);
      assert.equal(await frame.evaluate(() => window.currentXml), XML);
    }
    await send(app.page, "兼容 JSON 代码块");
    await diagramLoaded(app.page, 2);
    assert.equal(await frame.evaluate(() => window.loads.length), loads + 1);
  } finally { await app.close(); }
});

test("退出与新建后丢弃旧响应，不混入新对话", async () => {
  const app = await setup({ chat: async () => { await new Promise((resolve) => setTimeout(resolve, 400)); return { code: "0000", data: { content: "不应显示的旧回复" } }; } });
  try {
    await ready(app.page);
    await send(app.page, "旧会话");
    await app.page.getByRole("status", { name: "智能体正在回复", exact: true }).waitFor();
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await app.page.waitForTimeout(550);
    assert.equal(await app.page.getByText("不应显示的旧回复", { exact: true }).count(), 0);
    assert.equal(await app.page.locator(".message-user").count(), 0);
    await send(app.page, "退出前请求");
    await app.page.getByRole("status", { name: "智能体正在回复", exact: true }).waitFor();
    await app.page.getByRole("button", { name: "退出登录", exact: true }).click();
    await app.page.waitForURL("**/login");
    await app.page.waitForTimeout(550);
    assert.equal(await app.page.getByText("不应显示的旧回复", { exact: true }).count(), 0);
  } finally { await app.close(); }
});

test("手机/桌面布局、收起保留草稿；Enter 换行，Ctrl+Enter 发送且兼容中文输入法", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    const input = app.page.getByRole("textbox", { name: "输入消息" });
    await input.fill("第一行");
    await input.press("Enter");
    await input.pressSequentially("第二行");
    await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, isComposing: true, bubbles: true });
    await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, keyCode: 229, bubbles: true });
    await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, repeat: true, bubbles: true });
    assert.equal(app.calls.filter((call) => call.path.endsWith("/chat")).length, 0);
    assert.equal(await input.inputValue(), "第一行\n第二行");
    await input.press("Control+Enter");
    await diagramLoaded(app.page);
    assert.equal(app.calls.find((call) => call.path.endsWith("/chat")).body.message, "第一行\n第二行");
    for (const [width, height] of [[1440, 960], [768, 768], [390, 844], [320, 700]]) {
      await app.page.setViewportSize({ width, height });
      await input.fill("保留草稿");
      await app.page.locator("#agent-chat-panel").getByRole("button", { name: "收起对话", exact: true }).click();
      await app.page.getByRole("button", { name: "展开对话", exact: true }).click();
      assert.equal(await input.inputValue(), "保留草稿");
      const size = await app.page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, button: document.querySelector(".send-button").getBoundingClientRect().bottom, height: innerHeight }));
      assert(size.scroll <= size.width && size.button <= size.height);
    }
  } finally { await app.close(); }
});

test("Command+Enter 发送；Shift+Enter 仍换行，普通聊天不显示绘图示例", async () => {
  const app = await setup({ chat: async () => ({ code: "0000", data: { content: "收到" } }) });
  try {
    await ready(app.page);
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    const conversation = app.page.locator("#conversation-view");
    await agentReady(conversation, "100003");
    assert.equal(await conversation.getByRole("group", { name: "绘图示例" }).count(), 0);
    const input = conversation.getByRole("textbox", { name: "输入消息" });
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await input.pressSequentially("第二行");
    assert.equal(app.calls.filter((call) => call.path.endsWith("/chat")).length, 0);
    await input.press("Meta+Enter");
    await conversation.getByText("收到", { exact: true }).waitFor();
    assert.equal(app.calls.find((call) => call.path.endsWith("/chat")).body.message, "第一行\n第二行");
  } finally { await app.close(); }
});

test("绘图示例只填充可编辑草稿；首条发送后隐藏，新建对话恢复，手机不溢出", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    const input = app.page.getByRole("textbox", { name: "输入消息" });
    const examples = app.page.getByRole("group", { name: "绘图示例" });
    assert.equal(await examples.getByRole("button").count(), 2);
    assert((await input.boundingBox()).height >= 104);
    for (const title of ["绘制 H5 端登录流程图", "绘制电商购物流程图"]) {
      await examples.getByRole("button", { name: title, exact: true }).click();
      assert((await input.inputValue()).length > 150);
      assert((await input.inputValue()).includes(title.includes("H5") ? "手机号" : "库存"));
      assert(await input.evaluate((element) => element === document.activeElement));
      assert.equal(app.calls.filter((call) => /create_session|\/chat$/.test(call.path)).length, 0);
    }
    await input.press("Control+End");
    await input.pressSequentially("\n补充：请突出支付失败分支。");
    await input.press("Control+Enter");
    await diagramLoaded(app.page);
    assert.equal(await examples.count(), 0);
    assert(app.calls.find((call) => call.path.endsWith("/chat")).body.message.includes("补充：请突出支付失败分支。"));
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await examples.waitFor();
    assert.equal(await input.inputValue(), "");
    for (const [width, height] of [[1440, 960], [768, 768], [390, 844], [320, 700]]) {
      await app.page.setViewportSize({ width, height });
      await examples.getByRole("button", { name: "绘制 H5 端登录流程图", exact: true }).click();
      const layout = await input.evaluate((element) => ({ height: element.getBoundingClientRect().height, scrollWidth: document.documentElement.scrollWidth, width: innerWidth, bottom: document.querySelector(".send-button").getBoundingClientRect().bottom, viewportHeight: innerHeight }));
      assert(layout.height >= 104 && layout.height <= 208);
      assert(layout.scrollWidth <= layout.width && layout.bottom <= layout.viewportHeight);
    }
  } finally { await app.close(); }
});

test("顶部切换保留两边草稿、记录与 iframe；聊天模式独立 Session 且懒加载", async () => {
  const app = await setup({ chat: async (call) => ({ code: "0000", data: { content: call.body.message.startsWith("普通") ? "这是普通智能体回复。" : XML } }) });
  try {
    await ready(app.page);
    const diagram = app.page.locator("#diagram-view");
    const conversation = app.page.locator("#conversation-view");
    const frame = await app.page.locator(".diagrams-iframe").elementHandle();
    assert.equal(app.calls.filter((call) => call.path.endsWith("query_ai_agent_config_list")).length, 1);
    assert.equal(await app.page.locator("#conversation-chat-panel").count(), 0);
    await send(app.page, "绘图第一条");
    await diagramLoaded(app.page);
    await diagram.getByRole("textbox", { name: "输入消息" }).fill("流程图草稿");
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    await agentReady(conversation, "100003");
    // 开发模式 StrictMode 可探测性重跑初次挂载；只断言后续切换不重复加载列表。
    const listCallsAfterFirstVisit = app.calls.filter((call) => call.path.endsWith("query_ai_agent_config_list")).length;
    await conversation.getByRole("textbox", { name: "输入消息" }).fill("普通第一条");
    await conversation.getByRole("button", { name: "发送消息", exact: true }).click();
    await conversation.getByText("这是普通智能体回复。", { exact: true }).waitFor();
    await conversation.getByRole("textbox", { name: "输入消息" }).fill("聊天草稿");
    await app.page.getByRole("tab", { name: "流程图", exact: true }).click();
    assert.equal(await diagram.getByRole("textbox", { name: "输入消息" }).inputValue(), "流程图草稿");
    assert(await frame.evaluate((element) => element.isConnected));
    assert.equal(await diagram.locator(".message-user").count(), 1);
    await diagram.getByRole("textbox", { name: "输入消息" }).fill("绘图第二条");
    await diagram.getByRole("button", { name: "发送消息", exact: true }).click();
    await diagramLoaded(app.page, 2);
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    assert.equal(await conversation.getByRole("textbox", { name: "输入消息" }).inputValue(), "聊天草稿");
    await conversation.getByRole("textbox", { name: "输入消息" }).fill("普通第二条");
    await conversation.getByRole("button", { name: "发送消息", exact: true }).click();
    await conversation.locator(".message-agent").nth(1).waitFor();
    const chats = app.calls.filter((call) => call.path.endsWith("/chat"));
    assert.deepEqual(chats.map((call) => call.body.sessionId), ["server-session-1", "server-session-2", "server-session-1", "server-session-2"]);
    assert.deepEqual(chats.map((call) => call.body.agentId), ["100004", "100003", "100004", "100003"]);
    assert.equal(app.calls.filter((call) => call.path.endsWith("query_ai_agent_config_list")).length, listCallsAfterFirstVisit);
    assert.equal(await conversation.locator(".message-user").count(), 2);
  } finally { await app.close(); }
});

test("独立聊天展示 XML 原文但不覆盖图表；新建对话不清空绘图模式记录", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    await send(app.page, "绘图记录");
    await diagramLoaded(app.page);
    const frame = app.page.frames().find((item) => item.url().startsWith("https://embed.diagrams.net"));
    const before = await frame.evaluate(() => window.loads.length);
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    const conversation = app.page.locator("#conversation-view");
    await agentReady(conversation, "100003");
    await conversation.getByRole("textbox", { name: "输入消息" }).fill("纯聊天 XML");
    await conversation.getByRole("button", { name: "发送消息", exact: true }).click();
    await conversation.getByText(XML, { exact: true }).waitFor();
    assert.equal(await conversation.locator(".diagram-source").count(), 0);
    assert.equal(await frame.evaluate(() => window.loads.length), before);
    await conversation.getByRole("button", { name: "新建对话", exact: true }).click();
    assert.equal(await conversation.locator(".message-user").count(), 0);
    await app.page.getByRole("tab", { name: "流程图", exact: true }).click();
    assert.equal(await app.page.locator("#diagram-view .message-user").count(), 1);
  } finally { await app.close(); }
});

test("切换时后台响应只写回原聊天；退出后两种模式均不可继续请求", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const app = await setup({ chat: async () => { await gate; return { code: "0000", data: { content: "属于独立聊天的回答" } }; } });
  try {
    await ready(app.page);
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    const conversation = app.page.locator("#conversation-view");
    await agentReady(conversation, "100003");
    await conversation.getByRole("textbox", { name: "输入消息" }).fill("后台等待");
    await conversation.getByRole("button", { name: "发送消息", exact: true }).click();
    await conversation.getByRole("status", { name: "智能体正在回复", exact: true }).waitFor();
    await app.page.getByRole("tab", { name: "流程图", exact: true }).click();
    release();
    await conversation.getByText("属于独立聊天的回答", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await app.page.locator("#diagram-view").getByText("属于独立聊天的回答", { exact: true }).count(), 0);
    await app.page.getByRole("button", { name: "退出登录", exact: true }).click();
    await app.page.waitForURL("**/login");
    const count = app.calls.length;
    await app.page.goto(BASE_URL);
    await app.page.waitForURL("**/login");
    assert.equal(app.calls.length, count);
  } finally { release(); await app.close(); }
});

test("独立聊天的桌面/手机布局和顶部标签键盘切换", async () => {
  const app = await setup({ chat: async () => ({ code: "0000", data: { content: "普通回复" } }) });
  try {
    await ready(app.page);
    const diagramTab = app.page.getByRole("tab", { name: "流程图", exact: true });
    await diagramTab.focus();
    await diagramTab.press("ArrowRight");
    const conversation = app.page.locator("#conversation-view");
    await agentReady(conversation, "100003");
    for (const [width, height] of [[1440, 960], [1024, 768], [768, 768], [390, 844], [320, 700]]) {
      await app.page.setViewportSize({ width, height });
      const sizes = await conversation.evaluate((element) => {
        const send = element.querySelector(".send-button").getBoundingClientRect();
        const select = element.querySelector(".agent-identity").getBoundingClientRect();
        const nav = document.querySelector(".workspace-tabs").getBoundingClientRect();
        return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, bottom: send.bottom, selectRight: select.right, navRight: nav.right };
      });
      assert(sizes.scrollWidth <= width && sizes.bottom <= height && sizes.selectRight <= width && sizes.navRight <= width, JSON.stringify(sizes));
    }
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).press("Home");
    assert.equal(await diagramTab.getAttribute("aria-selected"), "true");
  } finally { await app.close(); }
});

test("按模式绑定 Agent，不受后端列表排序和其他编号影响", async () => {
  const app = await setup({ list: async () => ({ code: "0000", data: [AGENTS[1], AGENTS[2], AGENTS[0]] }), chat: async (call) => ({ code: "0000", data: { content: call.body.agentId === "100004" ? XML : "聊天智能体的回答" } }) });
  try {
    await ready(app.page);
    assert.equal(await app.page.locator("#agent-agent-sidebar .agent-identity").getAttribute("data-agent-id"), "100004");
    await send(app.page, "绘制流程");
    await diagramLoaded(app.page);
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    const conversation = app.page.locator("#conversation-view");
    await agentReady(conversation, "100003");
    assert.equal(await conversation.locator(".agent-identity").getAttribute("data-agent-id"), "100003");
    await conversation.getByRole("textbox", { name: "输入消息" }).fill("普通聊天");
    await conversation.getByRole("button", { name: "发送消息", exact: true }).click();
    await conversation.getByText("聊天智能体的回答", { exact: true }).waitFor();
    assert.deepEqual(app.calls.filter((call) => call.path.endsWith("create_session")).map((call) => call.body.agentId), ["100004", "100003"]);
    assert.deepEqual(app.calls.filter((call) => call.path.endsWith("/chat")).map((call) => call.body.agentId), ["100004", "100003"]);
  } finally { await app.close(); }
});

test("绘图书签保存、切换、更新置顶和刷新恢复，不额外调用模型", async () => {
  const secondXml = XML.replaceAll("审批", "采购");
  const app = await setup({ chat: async (call) => ({ code: "0000", data: { content: call.body.message.includes("采购") ? secondXml : XML } }) });
  try {
    await ready(app.page);
    const view = app.page.locator("#diagram-view");
    await send(app.page, "审批流程");
    await diagramLoaded(app.page);
    const first = (await localArchive(app.page)).bookmarks[0];
    assert.equal(first.title, "审批流程");
    assert.equal(first.messages.length, 2);
    assert.equal(first.diagram.xml, XML);
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await send(app.page, "采购流程");
    await diagramLoaded(app.page);
    let saved = await localArchive(app.page);
    const secondId = saved.activeId;
    assert.deepEqual(saved.bookmarks.map((item) => item.title), ["采购流程", "审批流程"]);
    await bookmarkItem(view, first.id).locator(".bookmark-select").click();
    await diagramLoaded(app.page);
    assert.equal(await editorFrame(app.page).evaluate(() => window.currentXml), XML);
    assert.deepEqual((await localArchive(app.page)).bookmarks.map((item) => item.title), ["采购流程", "审批流程"]);
    await send(app.page, "继续细化审批流程");
    await diagramLoaded(app.page, 2);
    saved = await localArchive(app.page);
    assert.equal(saved.bookmarks[0].id, first.id);
    assert.equal(saved.bookmarks[0].messages.length, 4);
    assert.deepEqual(app.calls.filter((call) => call.path.endsWith("/chat")).map((call) => call.body.sessionId), ["server-session-1", "server-session-2", "server-session-1"]);
    const posts = app.calls.filter((call) => call.method === "POST").length;
    await app.page.reload();
    await diagramLoaded(app.page, 2);
    assert.equal((await localArchive(app.page)).activeId, first.id);
    assert.equal(await view.locator(".message-user").count(), 2);
    await bookmarkItem(view, secondId).locator(".bookmark-select").click();
    await diagramLoaded(app.page);
    assert.equal(await editorFrame(app.page).evaluate(() => window.currentXml), secondXml);
    assert.equal(app.calls.filter((call) => call.method === "POST").length, posts);
  } finally { await app.close(); }
});

test("绘图仅在正确 load 确认后保存原始 XML，autosave/错误 load/失败事件都不提交", async () => {
  let responses = 0;
  const app = await setup({ editorAck: false, chat: async () => ({ code: "0000", data: { content: ++responses === 1 ? XML : XML.replaceAll("审批", "第二版图") } }) });
  try {
    await ready(app.page);
    await send(app.page, "需要确认渲染");
    await app.page.locator(".diagram-source").waitFor();
    let saved = await localArchive(app.page);
    assert.equal(saved.bookmarks[0].diagram, null);
    assert.deepEqual(saved.bookmarks[0].messages, []);
    assert.equal(saved.bookmarks[0].sessionId, null);
    await editorEvent(app.page, { event: "autosave", xml: XML.replaceAll("审批", "手工修改") });
    await editorEvent(app.page, { event: "load", xml: XML, error: "模拟加载失败" });
    await app.page.getByText("编辑器未能加载图表，请检查返回的 XML。", { exact: true }).waitFor();
    assert.equal((await localArchive(app.page)).bookmarks[0].diagram, null);
    await editorEvent(app.page, { event: "load", xml: XML.replaceAll("审批", "其他旧图") });
    assert.equal((await localArchive(app.page)).bookmarks[0].diagram, null);
    const reconnected = app.page.waitForEvent("framenavigated", { predicate: frame => frame.url().startsWith("https://embed.diagrams.net") });
    await app.page.getByRole("button", { name: "重新连接", exact: true }).click();
    const reconnectedFrame = await reconnected;
    await reconnectedFrame.waitForFunction(() => !!window.currentXml);
    assert.equal(await reconnectedFrame.evaluate(() => window.currentXml), XML);
    await editorEvent(app.page, { event: "load", xml: XML });
    await diagramLoaded(app.page);
    saved = await localArchive(app.page);
    assert.equal(saved.bookmarks[0].diagram.xml, XML);
    assert.equal(saved.bookmarks[0].messages.length, 2);
    assert.equal(saved.bookmarks[0].sessionId, "server-session-1");
    await send(app.page, "下一张图尚未确认");
    await app.page.waitForFunction(() => document.querySelectorAll(".diagram-source").length === 2);
    await editorEvent(app.page, { event: "load", xml: XML });
    saved = await localArchive(app.page);
    assert.equal(saved.bookmarks[0].diagram.xml, XML);
    assert.equal(saved.bookmarks[0].messages.length, 2);
  } finally { await app.close(); }
});

test("聊天独立书签立即保存，刷新恢复并复用 Session；不污染绘图书签", async () => {
  const app = await setup({ chat: async (call) => ({ code: "0000", data: { content: call.body.agentId === "100004" ? XML : `回复：${call.body.message}` } }) });
  try {
    await ready(app.page);
    await send(app.page, "绘图记录");
    await diagramLoaded(app.page);
    const originalDiagram = await localArchive(app.page);
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    const view = app.page.locator("#conversation-view");
    await agentReady(view, "100003");
    const input = view.getByRole("textbox", { name: "输入消息" });
    await input.fill("聊天第一条");
    await input.press("Control+Enter");
    await view.getByText("回复：聊天第一条", { exact: true }).waitFor();
    const first = (await localArchive(app.page, "conversation")).bookmarks[0];
    assert.equal(first.diagram, null);
    assert.equal(first.messages.length, 2);
    await view.getByRole("button", { name: "新建对话", exact: true }).click();
    await input.fill("聊天第二个书签");
    await input.press("Control+Enter");
    await view.getByText("回复：聊天第二个书签", { exact: true }).waitFor();
    await bookmarkItem(view, first.id).locator(".bookmark-select").click();
    await input.fill("聊天继续");
    await input.press("Meta+Enter");
    await view.getByText("回复：聊天继续", { exact: true }).waitFor();
    assert.equal((await localArchive(app.page, "conversation")).bookmarks[0].id, first.id);
    assert.deepEqual(await localArchive(app.page), originalDiagram);
    await app.page.reload();
    await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    await view.getByText("回复：聊天继续", { exact: true }).waitFor();
    assert.equal(await view.locator(".message-user").count(), 2);
    assert.equal(app.calls.filter((call) => call.path.endsWith("create_session")).length, 3);
    app.page.once("dialog", dialog => dialog.accept());
    await bookmarkItem(view, first.id).locator(".bookmark-delete").click();
    assert.equal((await localArchive(app.page, "conversation")).bookmarks.some(bookmark => bookmark.id === first.id), false);
    assert.deepEqual(await localArchive(app.page), originalDiagram);
  } finally { await app.close(); }
});

test("删除有确认，取消不删除；删除当前/最后书签后保留其他模式及无关浏览器数据", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    await send(app.page, "将被删除的书签");
    await diagramLoaded(app.page);
    const firstId = (await localArchive(app.page)).activeId;
    await app.page.evaluate(() => localStorage.setItem("unrelated", "keep"));
    const item = bookmarkItem(app.page.locator("#diagram-view"), firstId);
    app.page.once("dialog", dialog => dialog.dismiss());
    await item.locator(".bookmark-delete").click();
    assert.equal((await localArchive(app.page)).bookmarks.length, 1);
    app.page.once("dialog", dialog => dialog.accept());
    await item.locator(".bookmark-delete").click();
    const saved = await localArchive(app.page);
    assert.equal(saved.bookmarks.length, 1);
    assert.notEqual(saved.activeId, firstId);
    assert.deepEqual(saved.bookmarks[0].messages, []);
    assert.equal(saved.bookmarks[0].diagram, null);
    assert.equal(await app.page.locator(".message-user").count(), 0);
    assert.equal(await app.page.evaluate(() => localStorage.getItem("unrelated")), "keep");
    await app.page.reload();
    assert.equal((await localArchive(app.page)).bookmarks.some(bookmark => bookmark.id === firstId), false);
  } finally { await app.close(); }
});

test("切换书签后旧 XML 确认不能写入新书签；删除待渲染书签不会被迟到事件复活", async () => {
  const otherXml = XML.replaceAll("审批", "新书签图表");
  const app = await setup({ editorAck: false, chat: async call => ({ code: "0000", data: { content: call.body.message === "旧图" ? XML : otherXml } }) });
  try {
    await ready(app.page);
    await send(app.page, "旧图");
    await app.page.locator(".diagram-source").waitFor();
    const oldId = (await localArchive(app.page)).activeId;
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await send(app.page, "新图");
    await app.page.locator(".diagram-source").waitFor();
    await editorEvent(app.page, { event: "load", xml: XML });
    let saved = await localArchive(app.page);
    assert(saved.bookmarks.every(bookmark => bookmark.diagram === null && bookmark.messages.length === 0));
    await editorEvent(app.page, { event: "load", xml: otherXml });
    await diagramLoaded(app.page);
    saved = await localArchive(app.page);
    const currentId = saved.activeId;
    assert.equal(saved.bookmarks.find(bookmark => bookmark.id === currentId).diagram.xml, otherXml);
    app.page.once("dialog", dialog => dialog.accept());
    await bookmarkItem(app.page.locator("#diagram-view"), oldId).locator(".bookmark-delete").click();
    assert.equal((await localArchive(app.page)).bookmarks.some(bookmark => bookmark.id === oldId), false);
  } finally { await app.close(); }
});

test("浏览器存储损坏或禁用不覆盖旧数据，页面仍可聊天并明确提示", async () => {
  for (const broken of [true, false]) {
    const app = await setup({ initScript: { content: broken
      ? `localStorage.setItem(${JSON.stringify(ARCHIVE_KEYS.diagram)}, 'broken'); localStorage.setItem('unrelated','keep');`
      : `localStorage.setItem('unrelated','keep'); const original=Storage.prototype.setItem; Storage.prototype.setItem=function(key,value){if(key.startsWith('ai-agent-workspace:'))throw new DOMException('full','QuotaExceededError');return original.call(this,key,value)};` } });
    try {
      await ready(app.page);
      await app.page.locator("#diagram-view .bookmark-error").waitFor();
      await send(app.page, "仍可运行");
      await diagramLoaded(app.page);
      assert.equal(await app.page.evaluate((key) => localStorage.getItem(key), ARCHIVE_KEYS.diagram), broken ? "broken" : null);
      assert.equal(await app.page.evaluate(() => localStorage.getItem("unrelated")), "keep");
    } finally { await app.close(); }
  }
});

test("删除正在请求的书签会中止等待，迟到 HTTP 响应不能复活已删除记录", async () => {
  const app = await setup({ chat: async () => { await new Promise(resolve => setTimeout(resolve, 400)); return { code: "0000", data: { content: XML } }; } });
  try {
    await ready(app.page);
    const oldId = (await localArchive(app.page)).activeId;
    await send(app.page, "未完成的请求");
    await app.page.getByRole("status", { name: "智能体正在回复", exact: true }).waitFor();
    app.page.once("dialog", dialog => dialog.accept());
    await bookmarkItem(app.page.locator("#diagram-view"), oldId).locator(".bookmark-delete").click();
    await app.page.waitForTimeout(550);
    const saved = await localArchive(app.page);
    assert.equal(saved.bookmarks.some(bookmark => bookmark.id === oldId), false);
    assert.equal(saved.bookmarks.length, 1);
    assert.deepEqual(saved.bookmarks[0].messages, []);
    assert.equal(await app.page.locator(".message-user").count(), 0);
  } finally { await app.close(); }
});

test("其他标签页更新后暂停旧页面保存，刷新才读取新记录", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    const other = await app.context.newPage();
    await other.goto(BASE_URL);
    await agentReady(other, "100004");
    const external = await other.evaluate((key) => {
      const value = JSON.parse(localStorage.getItem(key));
      value.bookmarks[0].title = "另一个标签页的更新";
      value.bookmarks[0].updatedAt += 1;
      const raw = JSON.stringify(value);
      localStorage.setItem(key, raw);
      return raw;
    }, ARCHIVE_KEYS.diagram);
    await app.page.locator(".bookmark-error").filter({ hasText: "另一个标签页" }).waitFor();
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    assert.equal(await app.page.evaluate(key => localStorage.getItem(key), ARCHIVE_KEYS.diagram), external);
    await app.page.reload();
    await agentReady(app.page, "100004");
    assert.equal((await localArchive(app.page)).bookmarks[0].title, "另一个标签页的更新");
    assert.equal(await app.page.locator(".bookmark-error").count(), 0);
    await other.close();
  } finally { await app.close(); }
});

test("写入前发现存储变化时，即使还没收到 storage 事件也不覆盖新值", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    const external = await app.page.evaluate((key) => {
      const value = JSON.parse(localStorage.getItem(key));
      value.bookmarks[0].title = "尚未通知的外部改动";
      const raw = JSON.stringify(value);
      localStorage.setItem(key, raw);
      return raw;
    }, ARCHIVE_KEYS.diagram);
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    await app.page.locator(".bookmark-error").filter({ hasText: "未覆盖已有记录" }).waitFor();
    assert.equal(await app.page.evaluate(key => localStorage.getItem(key), ARCHIVE_KEYS.diagram), external);
  } finally { await app.close(); }
});

test("后端列表不可用时仍能从浏览器恢复对话和图表，只禁用新请求", async () => {
  let offline = false;
  const app = await setup({ list: async () => offline ? { code: "0001", info: "后端暂不可用" } : { code: "0000", data: AGENTS } });
  try {
    await ready(app.page);
    await send(app.page, "离线可查的记录");
    await diagramLoaded(app.page);
    const saved = await localArchive(app.page);
    offline = true;
    await app.page.reload();
    await app.page.locator(".agent-list-error").waitFor();
    await diagramLoaded(app.page);
    assert.equal(await app.page.locator(".message-user").count(), 1);
    assert.equal(await editorFrame(app.page).evaluate(() => window.currentXml), XML);
    assert.deepEqual(await localArchive(app.page), saved);
    await app.page.getByRole("textbox", { name: "输入消息" }).fill("不能继续发送");
    assert(await app.page.getByRole("button", { name: "发送消息", exact: true }).isDisabled());
  } finally { await app.close(); }
});

test("切换用户后读取独立书签，不把前一用户的本地记录带过去", async () => {
  const app = await setup();
  try {
    await ready(app.page);
    await send(app.page, "admin 的流程");
    await diagramLoaded(app.page);
    const original = await localArchive(app.page);
    await app.context.addCookies([{ name: "ai_agent_login", value: encodeURIComponent(JSON.stringify({ user: "reader", ts: Date.now() })), url: BASE_URL }]);
    await app.page.reload();
    await agentReady(app.page, "100004");
    assert.equal(await app.page.locator(".message-user").count(), 0);
    await send(app.page, "reader 的流程");
    await diagramLoaded(app.page);
    assert.deepEqual(await localArchive(app.page), original);
    const reader = await app.page.evaluate(() => JSON.parse(localStorage.getItem("ai-agent-workspace:v1:reader:diagram:100004")));
    assert.equal(reader.userId, "reader");
    assert.equal(reader.bookmarks[0].messages[0].content, "reader 的流程");
  } finally { await app.close(); }
});

test("后端会话失效：保留本地历史，不自动重发，手动重试才创建新 Session", async () => {
  let attempt = 0;
  const app = await setup({ chat: async () => ++attempt === 2 ? { code: "0002", info: "会话不存在或已失效，请新建对话" } : { code: "0000", data: { content: XML } } });
  try {
    await ready(app.page);
    await send(app.page, "原对话");
    await diagramLoaded(app.page);
    const saved = await localArchive(app.page);
    await app.page.reload();
    await diagramLoaded(app.page);
    await send(app.page, "继续原对话");
    await app.page.getByText(/不会自动恢复模型的旧上下文/).waitFor();
    assert.equal(app.calls.filter(call => call.path.endsWith("/chat")).length, 2);
    assert.equal((await localArchive(app.page)).bookmarks[0].messages.length, 2);
    assert.equal((await localArchive(app.page)).bookmarks[0].sessionId, null);
    await app.page.getByRole("button", { name: "重试本条", exact: true }).click();
    await diagramLoaded(app.page, 2);
    assert.equal((await localArchive(app.page)).activeId, saved.activeId);
    assert.equal(app.calls.filter(call => call.path.endsWith("create_session")).length, 2);
    assert.equal((await localArchive(app.page)).bookmarks[0].sessionId, "server-session-2");
  } finally { await app.close(); }
});

test("手机书签抽屉可打开、选择及 Escape 关闭，不挤出输入框", async () => {
  const app = await setup({ viewport: { width: 320, height: 700 } });
  try {
    await ready(app.page);
    const open = app.page.getByRole("button", { name: "展开对话书签", exact: true });
    await open.click();
    await app.page.getByRole("button", { name: "新建对话书签", exact: true }).click();
    assert.equal(await open.getAttribute("aria-expanded"), "false");
    await open.click();
    await app.page.getByRole("button", { name: "收起对话书签", exact: true }).press("Escape");
    assert.equal(await open.getAttribute("aria-expanded"), "false");
    const layout = await app.page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, bottom: document.querySelector(".send-button").getBoundingClientRect().bottom, height: innerHeight }));
    assert(layout.scrollWidth <= layout.width && layout.bottom <= layout.height);
  } finally { await app.close(); }
});

test("三处分隔条拖拽可调，保留编辑器尺寸、草稿与各页宽度", async () => {
  const app = await setup({ viewport: { width: 1680, height: 960 } });
  const page = app.page;
  async function width(selector) {
    return page.locator(selector).evaluate((element) => element.getBoundingClientRect().width);
  }
  async function drag(label, delta) {
    const box = await page.getByRole("separator", { name: label }).boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 7 });
    await page.mouse.up();
  }
  try {
    await ready(page);
    const iframe = page.locator(".diagrams-iframe");
    await iframe.waitFor();
    const frame = await iframe.elementHandle();
    const bookmark = await width("#flow-bookmark-pane");
    await drag("调整绘图书签宽度", 60);
    assert.equal(await width("#flow-bookmark-pane"), bookmark + 60);
    const assistant = await width("#agent-chat-panel");
    await drag("调整流程助手宽度", -75);
    assert.equal(await width("#agent-chat-panel"), assistant + 75);
    await drag("调整流程助手宽度", -420);
    assert(await width(".diagrams-iframe") >= 864);
    const assistantResized = await width("#agent-chat-panel");
    const editorResized = await width(".diagrams-iframe");
    await page.locator("#agent-chat-panel").getByRole("textbox", { name: "输入消息" }).fill("保留拖拽前的草稿");
    await page.locator("#agent-chat-panel").getByRole("button", { name: "收起对话", exact: true }).click();
    assert(await width(".diagrams-iframe") > editorResized);
    await page.getByRole("button", { name: "展开对话", exact: true }).click();
    assert.equal(await width("#agent-chat-panel"), assistantResized);
    assert.equal(await width(".diagrams-iframe"), editorResized);

    await page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    await agentReady(page.locator("#conversation-view"), "100003");
    assert.equal(await width(".diagrams-iframe"), editorResized);
    assert.equal(await iframe.evaluate((element) => getComputedStyle(element).visibility), "hidden");
    const sidebar = await width("#conversation-agent-sidebar");
    const divider = page.getByRole("separator", { name: "调整聊天书签宽度" });
    await drag("调整聊天书签宽度", 64);
    assert.equal(await width("#conversation-agent-sidebar"), sidebar + 64);
    await divider.press("ArrowRight");
    assert.equal(await width("#conversation-agent-sidebar"), sidebar + 76);
    await page.getByRole("tab", { name: "流程图", exact: true }).click();
    assert(await frame.evaluate((element) => element.isConnected));
    assert.equal(await width(".diagrams-iframe"), editorResized);
    assert.equal(await page.getByRole("textbox", { name: "输入消息" }).inputValue(), "保留拖拽前的草稿");
    await page.getByRole("tab", { name: "智能体对话", exact: true }).click();
    assert.equal(await width("#conversation-agent-sidebar"), sidebar + 76);
  } finally { await app.close(); }
});

test("中等视口助手叠放不挤画布，手机收起再打开也不会把 iframe 压成零宽", async () => {
  for (const viewport of [{ width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    const app = await setup({ viewport });
    try {
      await ready(app.page);
      const editor = app.page.locator(".diagrams-iframe");
      await editor.waitFor({ state: "attached" });
      const width = () => editor.evaluate((element) => element.getBoundingClientRect().width);
      const initial = await width();
      assert(initial > 0);
      assert(await app.page.locator("#agent-chat-panel").isVisible());
      await app.page.locator("#agent-chat-panel").getByRole("button", { name: "收起对话", exact: true }).click();
      assert.equal(await width(), initial);
      await app.page.getByRole("button", { name: "展开对话", exact: true }).click();
      assert.equal(await width(), initial);
      assert.equal(await app.page.getByRole("separator", { name: "调整流程助手宽度" }).count(), 0);
      assert(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally { await app.close(); }
  }
});

test("缺少本模式 Agent 时明确提示且不回退到另一个 Agent", async () => {
  for (const mode of ["diagram", "conversation"]) {
    const app = await setup({ list: async () => ({ code: "0000", data: mode === "diagram" ? [AGENTS[2]] : [AGENTS[0]] }) });
    try {
      await app.page.goto(BASE_URL);
      if (mode === "conversation") await app.page.getByRole("tab", { name: "智能体对话", exact: true }).click();
      const view = app.page.locator(mode === "diagram" ? "#diagram-view" : "#conversation-view");
      await view.locator(".agent-list-error").filter({ hasText: mode === "diagram" ? "100004" : "100003" }).waitFor();
      await view.getByRole("textbox", { name: "输入消息" }).fill("不应该错发给另一个 Agent");
      assert(await view.getByRole("button", { name: "发送消息", exact: true }).isDisabled());
      assert.equal(app.calls.filter((call) => call.path.endsWith("create_session") || call.path.endsWith("/chat")).length, 0);
    } finally { await app.close(); }
  }
});
