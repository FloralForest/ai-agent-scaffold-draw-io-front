"use client";

import { Eye, EyeOff, LogIn, ShieldAlert, Sparkles, UserRound } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { clearLogin, readLogin, writeLogin } from "@/utils/cookie";
import preview from "@/assets/login-workbench-preview.png";

export default function LoginPage() {
  const router = useRouter();
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorField, setErrorField] = useState<"username" | "password" | null>(null);
  const userRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (readLogin()) router.replace("/"); }, [router]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError("");
    setErrorField(null);
    if (!user.trim() || !password) {
      setError("请输入账号和密码。");
      setErrorField(!user.trim() ? "username" : "password");
      (!user.trim() ? userRef : passwordRef).current?.focus();
      return;
    }
    // 参考页面没有登录 API：这里只做演示比较，不伪造 Token 或服务端认证。
    if (user.trim() !== "admin" || password !== "admin") {
      clearLogin();
      setError("账号或密码错误。");
      setErrorField("password");
      passwordRef.current?.focus();
      return;
    }
    setSubmitting(true);
    writeLogin(user.trim());
    if (!readLogin()) { setError("无法保存登录标记，请检查浏览器 Cookie 设置。"); setSubmitting(false); return; }
    setPassword("");
    router.replace("/");
  }

  function fillDemo() {
    setUser("admin");
    setPassword("admin");
    setError("");
    setErrorField(null);
    userRef.current?.focus();
  }

  return (
    <main className="login-layout">
      <section className="login-brand" aria-label="AI 智能体工作台">
        <div className="login-brand-title"><span className="application-mark"><Sparkles size={23} aria-hidden="true" /></span><span>AI 智能体工作台</span></div>
        {/* 资源已迁入前端 src/assets，不再引用后端 docs 的图片地址。 */}
        <div className="login-visual"><Image src={preview} alt="AI 智能体工作台对话预览" sizes="(max-width: 760px) 100vw, 42vw" priority /></div>
        <p className="login-brand-note">本地工作区</p>
      </section>
      <section className="login-main" aria-labelledby="login-title">
        <form className="login-form" onSubmit={submit} noValidate>
          <span className="login-eyebrow">欢迎回来</span>
          <h1 id="login-title">登录工作台</h1>
          <p className="login-subtitle">本地演示账号：admin / admin</p>
          <label htmlFor="username">账号</label>
          <input ref={userRef} id="username" name="username" placeholder="请输入账号" autoComplete="username" maxLength={128} value={user} onChange={(event) => setUser(event.target.value)} aria-invalid={errorField === "username" || undefined} aria-describedby={error ? "login-error" : undefined} />
          <label htmlFor="password">密码</label>
          <div className="password-field">
            <input ref={passwordRef} id="password" name="password" type={showPassword ? "text" : "password"} placeholder="请输入密码" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} aria-invalid={errorField === "password" || undefined} aria-describedby={error ? "login-error" : undefined} />
            <button className="icon-button" type="button" title={showPassword ? "隐藏密码" : "显示密码"} aria-label={showPassword ? "隐藏密码" : "显示密码"} onClick={() => setShowPassword((current) => !current)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
          </div>
          {error && <p className="login-error" id="login-error" role="alert">{error}</p>}
          <button className="login-submit" type="submit" disabled={submitting}><LogIn size={18} />{submitting ? "正在进入" : "登录"}</button>
          <button className="login-fill-demo" type="button" disabled={submitting} onClick={fillDemo}><UserRound size={17} />填入演示账号</button>
          <p className="login-demo-boundary"><ShieldAlert size={17} aria-hidden="true" /><span>仅限本地演示，不是真实账号鉴权。</span></p>
        </form>
        <footer className="login-footer">AI Agent Scaffold</footer>
      </section>
    </main>
  );
}
