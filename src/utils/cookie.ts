import type { LoginMarker } from "@/types/api";

const COOKIE_NAME = "ai_agent_login";
const MAX_AGE = 7 * 24 * 60 * 60;

export function clearLogin() {
  if (typeof document === "undefined") return;
  // 只删除工作台自己的标记，不清空整个站点的 Cookie 或本地数据。
  document.cookie = `${COOKIE_NAME}=; Max-Age=0; Path=/; SameSite=Lax`;
}

export function readLogin(): LoginMarker | null {
  if (typeof document === "undefined") return null;
  try {
    const item = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
    if (!item) return null;
    const value: unknown = JSON.parse(decodeURIComponent(item.slice(COOKIE_NAME.length + 1)));
    if (!value || typeof value !== "object" || !("user" in value) || !("ts" in value)) throw new Error("invalid marker");
    if (typeof value.user !== "string" || !value.user.trim() || value.user.length > 128 || typeof value.ts !== "number" || !Number.isSafeInteger(value.ts)) throw new Error("invalid marker");
    const age = Date.now() - value.ts;
    if (age < -300_000 || age > MAX_AGE * 1000) throw new Error("expired marker");
    return { user: value.user.trim(), ts: value.ts };
  } catch {
    clearLogin();
    return null;
  }
}

export function writeLogin(user: string) {
  // 不存密码或模型密钥。JS Cookie 无法提供 HttpOnly，也不构成后端鉴权。
  const value = encodeURIComponent(JSON.stringify({ user, ts: Date.now() }));
  document.cookie = `${COOKIE_NAME}=${value}; Max-Age=${MAX_AGE}; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
}
