/** 正式存储结构回归，纯内存替身，不访问真实浏览器数据。 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = await fs.readFile(new URL("../utils/conversation-storage.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const storage = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

function fixture() {
  const first = storage.newBookmark("100004", "diagram", 1000);
  const second = storage.newBookmark("100004", "diagram", 2000);
  return { version: 1, userId: "admin", mode: "diagram", agentId: "100004", activeId: first.id, bookmarks: [first, second] };
}

test("统一结构往返、按更新时间排序、白名单字段及用户/模式/Agent 隔离", () => {
  const archive = fixture();
  archive.apiKey = "must-not-keep";
  archive.bookmarks[0].secret = "must-not-keep";
  archive.bookmarks[0].messages = [{ id: "user-1", role: "user", content: "你好", rawResponse: "must-not-keep" }];
  const parsed = storage.parseConversationArchive(JSON.stringify(archive), "admin", "diagram", "100004");
  assert.equal(parsed.bookmarks[0].updatedAt, 2000);
  assert.equal(parsed.activeId, archive.activeId);
  assert(!JSON.stringify(parsed).includes("must-not-keep"));
  for (const owner of [["other", "diagram", "100004"], ["admin", "conversation", "100004"], ["admin", "diagram", "new-agent"]]) {
    assert.throws(() => storage.parseConversationArchive(JSON.stringify(archive), ...owner));
  }
  assert.notEqual(storage.conversationStorageKey("admin", "diagram", "100004"), storage.conversationStorageKey("admin", "conversation", "100003"));
});

test("拒绝损坏、未知版本、重复编号、丢失当前书签或不属于消息的图表", () => {
  for (const modify of [
    archive => { archive.version = 2; },
    archive => { archive.activeId = "missing"; },
    archive => { archive.bookmarks.push(archive.bookmarks[0]); },
    archive => { archive.bookmarks[0].updatedAt = -1; },
    archive => { archive.bookmarks[0].updatedAt = Number.MAX_SAFE_INTEGER; },
    archive => { archive.bookmarks[0].messages = [{ id: "welcome", role: "agent", content: "保留 ID" }]; },
    archive => { archive.bookmarks[0].diagram = { id: "missing-message", xml: "<mxfile/>" }; },
  ]) {
    const archive = fixture();
    modify(archive);
    assert.throws(() => storage.parseConversationArchive(JSON.stringify(archive), "admin", "diagram", "100004"));
  }
  assert.throws(() => storage.parseConversationArchive("not-json", "admin", "diagram", "100004"));
});

test("保存只写自身条目；损坏读取和空间不足不清理旧记录", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map([["unrelated", "keep"]]);
  const fake = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: fake });
  try {
    const archive = fixture();
    const key = storage.conversationStorageKey("admin", "diagram", "100004");
    assert.equal(storage.writeConversationArchive(archive), "");
    const previous = data.get(key);
    fake.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    assert.match(storage.writeConversationArchive(archive), /保存失败/);
    assert.equal(data.get(key), previous);
    data.set(key, "broken");
    assert.equal(storage.readConversationArchive("admin", "diagram", "100004").blocked, true);
    assert.equal(data.get(key), "broken");
    assert.equal(data.get("unrelated"), "keep");
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});
