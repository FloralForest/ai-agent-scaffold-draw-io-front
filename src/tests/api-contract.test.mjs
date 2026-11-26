/** 正式接口封装回归：node --test src/tests/api-contract.test.mjs；无需后端或模型。 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const configPath = new URL("../config/api-config.ts", import.meta.url);
const agentPath = new URL("../api/agent.ts", import.meta.url);
function moduleUrl(source) {
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
  return `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`;
}
// 测试时仅在内存转译源码，解析 @ 别名；不产生临时 JS 文件，也不改生产配置。
const configUrl = moduleUrl(await fs.readFile(configPath, "utf8"));
const typesUrl = moduleUrl(await fs.readFile(new URL("../types/api.ts", import.meta.url), "utf8"));
const api = await import(moduleUrl((await fs.readFile(agentPath, "utf8"))
  .replace('"@/config/api-config"', JSON.stringify(configUrl)).replace('"@/types/api"', JSON.stringify(typesUrl))));
const config = await import(configUrl);
const REQUEST = { agentId: "100004", userId: "admin", sessionId: "from-server", message: "测试" };
function json(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
const ndjsonHeaders = { "Content-Type": "application/x-ndjson; charset=UTF-8" };

test("进度先到、中文分块不乱码，白名单外字段不下发给组件，最终结果仅请求一次", async (t) => {
  let stream;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls++;
    assert.equal(url, config.apiUrl(config.API_CONFIG.paths.chatProgress));
    assert.deepEqual(JSON.parse(options.body), REQUEST);
    assert.equal(options.headers.Accept, "application/x-ndjson");
    assert.equal(options.headers["Content-Type"], "application/json");
    return new Response(new ReadableStream({ start(controller) { stream = controller; } }), { headers: ndjsonHeaders });
  });
  const events = [];
  let resolveStage;
  const stageArrived = new Promise((resolve) => { resolveStage = resolve; });
  const pending = api.chatWithProgress(REQUEST, (event) => { events.push(event); if (event.kind === "stage") resolveStage(); });
  const encoder = new TextEncoder();
  stream.enqueue(encoder.encode('{"kind":"accepted"}\n{"kind":"stage","id":1,"stage":"plan","status":"running","private":"不可展示"}\n'));
  await stageArrived;
  assert.deepEqual(events, [{ kind: "accepted" }, { kind: "stage", id: 1, stage: "plan", status: "running" }]);
  const result = encoder.encode('{"kind":"result","content":"最终答复"}\n');
  const boundary = result.findIndex((byte) => byte > 127) + 1;
  stream.enqueue(result.slice(0, boundary));
  stream.enqueue(result.slice(boundary));
  stream.close();
  assert.deepEqual(await pending, { content: "最终答复" });
  assert.equal(calls, 1);
});

test("进度断流、服务异常、旧后端都不自动回退或重发", async (t) => {
  for (const [body, status, kind, message] of [
    ['{"kind":"accepted"}\n', 200, "protocol", /未收到最终结果/],
    ['{"kind":"error","code":"session_expired","detail":"不应展示"}\n', 200, "business", /会话不存在/],
    ['{"kind":"stage","stage":"unknown"}\n', 200, "protocol", /无法识别/],
    ["Not found", 404, "http", /缺少进度接口/],
  ]) {
    let calls = 0;
    const mock = t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return new Response(body, { status, headers: ndjsonHeaders });
    });
    await assert.rejects(api.chatWithProgress(REQUEST, () => {}), (error) => error.kind === kind && message.test(error.message) && !error.message.includes("不应展示"));
    assert.equal(calls, 1);
    mock.mock.restore();
  }
});

test("严格业务成功码、字段校验和最小返回对象", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ code: "0000", data: [{ agentId: "9007199254740993123", agentName: "图表", agentDesc: "说明", apiKey: "must-not-return" }] }));
  assert.deepEqual(await api.queryAgents(), [{ agentId: "9007199254740993123", agentName: "图表", agentDesc: "说明" }]);
  for (const payload of [{ code: 0, data: [] }, { code: "0000", data: {} }, { code: "0000", data: [{ agentId: 10, agentName: "错误编号" }] }]) {
    globalThis.fetch = async () => json(payload);
    await assert.rejects(api.queryAgents(), (error) => error.kind === "protocol");
  }
  globalThis.fetch = async () => json({ code: "0000", data: { content: "" } });
  await assert.rejects(api.chat(REQUEST), (error) => error.kind === "protocol");
  globalThis.fetch = async () => json({ code: "0000", data: {} });
  await assert.rejects(api.createSession(REQUEST), (error) => error.kind === "protocol");
});

test("统一 URL、JSON 字段和不携带 Cookie/伪造 Token", async (t) => {
  let captured;
  t.mock.method(globalThis, "fetch", async (url, options) => { captured = { url, options }; return json({ code: "0000", data: { content: "成功" } }); });
  await api.chat({ ...REQUEST, password: "not-allowed", apiKey: "not-allowed" });
  assert.equal(captured.url, config.apiUrl(config.API_CONFIG.paths.chat));
  assert.deepEqual(JSON.parse(captured.options.body), REQUEST);
  assert.equal(captured.options.credentials, "omit");
  assert.equal(captured.options.headers.Accept, "application/json");
  assert(!("Authorization" in captured.options.headers));
});

test("HTTP、非 JSON、网络与业务错误分类；错误中疑似凭据不展示", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("bad gateway", { status: 502 }));
  await assert.rejects(api.queryAgents(), (error) => error.kind === "http");
  globalThis.fetch = async () => new Response("not-json");
  await assert.rejects(api.queryAgents(), (error) => error.kind === "protocol");
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(api.queryAgents(), (error) => error.kind === "network");
  globalThis.fetch = async () => json({ code: "0001", info: "api key=hidden-value" });
  await assert.rejects(api.queryAgents(), (error) => error.kind === "business" && !error.message.includes("hidden-value"));
});

test("超时覆盖响应体读取；外部取消分类；没有自动重试", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    return { ok: true, async json() { return new Promise((_resolve, reject) => {
      const abort = () => reject(new DOMException("Aborted", "AbortError"));
      if (options.signal.aborted) abort();
      else options.signal.addEventListener("abort", abort, { once: true });
    }); } };
  });
  await assert.rejects(api.chat(REQUEST, { timeoutMs: 15 }), (error) => error.kind === "timeout");
  assert.equal(calls, 1);
  const controller = new AbortController();
  const pending = api.chat(REQUEST, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.kind === "cancelled");
  assert.equal(calls, 2);
});

test("停止后发起的请求不会执行 POST", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(api.chatWithProgress(REQUEST, () => {}, { signal: controller.signal }), { kind: "cancelled" });
  assert.equal(fetch.mock.callCount(), 0);
});

for (const kind of ["cancelled", "timeout"]) {
  test(`已收到进度时 ${kind} 只取消流式读端，不重发 POST`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const controller = new AbortController();
    let markAccepted;
    const accepted = new Promise((resolve) => { markAccepted = resolve; });
    let transportSignal;
    let cancelCount = 0;
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
      transportSignal = options.signal;
      return new Response(new ReadableStream({
        start(writer) { writer.enqueue(new TextEncoder().encode('{"kind":"accepted"}\n')); },
        cancel() { cancelCount++; },
      }), { headers: ndjsonHeaders });
    });
    const pending = assert.rejects(
      api.chatWithProgress(REQUEST, markAccepted, { signal: controller.signal, timeoutMs: 1000 }),
      { kind },
    );
    await accepted;
    if (kind === "cancelled") controller.abort();
    else t.mock.timers.tick(1000);
    await pending;
    assert.equal(cancelCount, 1);
    assert.equal(transportSignal.aborted, false);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test("原始流按 UTF-8 解码，不把网络块当 SSE 或完整消息", async (t) => {
  const bytes = new TextEncoder().encode("中文流式文本");
  const chunks = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, config.apiUrl(config.API_CONFIG.paths.chatStream));
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes.slice(0, 2)); controller.enqueue(bytes.slice(2, 7)); controller.enqueue(bytes.slice(7)); controller.close(); } }));
  });
  await api.chatStream(REQUEST, (text) => chunks.push(text));
  assert.equal(chunks.join(""), "中文流式文本");
});

test("绘图单独延长等待，超过三分钟后仍接收结果；普通聊天和会话创建仍为三分钟", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => new Promise((resolve, reject) => {
    requests.push({ url, signal: options.signal, resolve });
    options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  }));

  const drawing = api.chatWithProgress(REQUEST, () => {});
  const ordinary = assert.rejects(api.chatWithProgress({ ...REQUEST, agentId: config.WORKSPACE_AGENT_IDS.conversation }, () => {}), (error) => error.kind === "timeout");
  const creating = assert.rejects(api.createSession(REQUEST), (error) => error.kind === "timeout");
  t.mock.timers.tick(180_000);
  await Promise.all([ordinary, creating]);
  assert.deepEqual(requests.map(({ signal }) => signal.aborted), [false, true, true]);
  t.mock.timers.tick(76_000);
  requests[0].resolve(new Response('{"kind":"accepted"}\n{"kind":"result","content":"绘图结果"}\n', { headers: ndjsonHeaders }));
  assert.deepEqual(await drawing, { content: "绘图结果" });
  assert.equal(requests.length, 3);

  const limit = assert.rejects(api.chatWithProgress(REQUEST, () => {}), (error) => error.kind === "timeout");
  t.mock.timers.tick(15 * 60_000 - 1);
  assert.equal(requests[3].signal.aborted, false);
  t.mock.timers.tick(1);
  await limit;
  assert.equal(requests.length, 4);
});
