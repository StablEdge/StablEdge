/**
 * 设备级登录页主题的运行时（方案 2.12 / 4.1）：登录页和启动画面共用一份。
 *
 * - `ui_login_theme_get` / `ui_login_theme_asset_read` 不要账号、不过 scope guard，前端 IPC 封装
 *   也不拦，登录前就能调。
 * - 引用计数：登录页、启动画面挂着时 `retainLoginTheme`；都放掉后过一小会儿撤掉资源地址，
 *   登录页切到启动画面（或反过来）中间不重读。
 * - 启动保护：主窗口第一次读之前先看设备级崩溃计数，连续两次套完 10 秒内崩溃就先
 *   `ui_login_theme_reset` 回官方，`crashReset` 让登录页提示一句。
 * - 登录页 token 只在登录页挂着时写进独立的 `<style id="se-login-theme">`，不碰账号主题那份。
 */
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { LoginThemePayload, ModeTokens } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { isMainWindow } from "../../../platform/windowIdentity";
import { setBrandLogo } from "../../../shared/ui/brandLogo";
import { themeApi } from "../api/themeApi";
import { createThemeAssetPool, type ThemeAssetPool } from "../runtime/themeAssetUrls";
import { buildThemeTokenCss } from "../runtime/themeTokenCss";
import { loginThemeCrashGuard, writeLoginThemeCache } from "./loginThemeCache";

export const LOGIN_THEME_STYLE_ID = "se-login-theme";
/** 最后一个使用者放掉后多久撤资源地址。 */
export const LOGIN_THEME_RELEASE_GRACE_MS = 1500;

export type LoginThemeStatus = "idle" | "loading" | "ready";

export interface LoginThemeSnapshot {
  status: LoginThemeStatus;
  /** `null` = 官方（没设、已回官方或读失败）。 */
  payload: LoginThemePayload | null;
  pool: ThemeAssetPool | null;
  /** `brand.logo` 的地址；同时登记到 brandLogo 的 login 层。 */
  logoUrl: string | null;
  /** 本次启动因连续崩溃回了官方登录页。 */
  crashReset: boolean;
}

const IDLE: LoginThemeSnapshot = {
  status: "idle",
  payload: null,
  pool: null,
  logoUrl: null,
  crashReset: false,
};

let snapshot: LoginThemeSnapshot = IDLE;
let pending: Promise<LoginThemeSnapshot> | null = null;
let generation = 0;
let refs = 0;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let guardChecked = false;
const listeners = new Set<() => void>();

function publish(next: LoginThemeSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function getLoginThemeSnapshot(): LoginThemeSnapshot {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 主窗口每个进程只判一次；触发了就先回官方。返回是否触发。 */
async function checkCrashGuard(): Promise<boolean> {
  if (guardChecked || !isMainWindow()) return false;
  guardChecked = true;
  if (!loginThemeCrashGuard.evaluate()) return false;
  logger.warn("login theme crash guard tripped; resetting to the official login page");
  writeLoginThemeCache(null);
  try {
    await themeApi.loginReset();
  } catch (error) {
    logger.warn("login theme reset failed", error);
  }
  return true;
}

async function load(gen: number): Promise<LoginThemeSnapshot> {
  const crashReset = await checkCrashGuard();
  let payload: LoginThemePayload | null = null;
  try {
    payload = await themeApi.loginGet();
  } catch (error) {
    logger.warn("load login theme failed", error);
  }
  if (gen !== generation) return snapshot;
  const pool = payload ? createThemeAssetPool(payload.assets, themeApi.loginReadAsset) : null;
  const logoUrl = pool ? await pool.url(payload?.manifest.brand?.logo) : null;
  if (gen !== generation) {
    pool?.revokeAll();
    return snapshot;
  }
  pending = null;
  writeLoginThemeCache(payload);
  if (isMainWindow()) {
    if (payload) loginThemeCrashGuard.arm();
    else loginThemeCrashGuard.disarm();
  }
  setBrandLogo("login", logoUrl);
  const next: LoginThemeSnapshot = {
    status: "ready",
    payload,
    pool,
    logoUrl,
    crashReset: crashReset || snapshot.crashReset,
  };
  publish(next);
  return next;
}

/** 读一次（已读过直接返回）。 */
export function ensureLoginTheme(): Promise<LoginThemeSnapshot> {
  if (snapshot.status === "ready") return Promise.resolve(snapshot);
  if (pending) return pending;
  const gen = ++generation;
  publish({ ...snapshot, status: "loading" });
  pending = load(gen);
  return pending;
}

function dispose(keepCrashReset: boolean): void {
  generation += 1;
  pending = null;
  snapshot.pool?.revokeAll();
  setBrandLogo("login", null);
  publish({ ...IDLE, crashReset: keepCrashReset && snapshot.crashReset });
}

/** 设备级副本变了（登录页上点了恢复官方）：撤掉旧的、重读。 */
export function reloadLoginTheme(): Promise<LoginThemeSnapshot> {
  dispose(false);
  return ensureLoginTheme();
}

/** 登录页 / 启动画面挂着期间持有；返回放手函数。 */
export function retainLoginTheme(): () => void {
  refs += 1;
  if (releaseTimer !== null) clearTimeout(releaseTimer);
  releaseTimer = null;
  void ensureLoginTheme();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    refs -= 1;
    if (refs > 0) return;
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (refs === 0) dispose(true);
    }, LOGIN_THEME_RELEASE_GRACE_MS);
  };
}

/** 只订阅，不持有。 */
export function useLoginThemeSnapshot(): LoginThemeSnapshot {
  return useSyncExternalStore(subscribe, getLoginThemeSnapshot, getLoginThemeSnapshot);
}

/** 挂载期间持有并订阅。 */
export function useLoginTheme(enabled = true): LoginThemeSnapshot {
  useEffect(() => (enabled ? retainLoginTheme() : undefined), [enabled]);
  return useLoginThemeSnapshot();
}

/** 资源哈希 → `blob:` 地址；池撤掉或没有时为 null。 */
export function useLoginAssetUrl(
  pool: ThemeAssetPool | null,
  hash: string | null | undefined,
): string | null {
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null);
  const key = pool && hash ? hash : null;
  useEffect(() => {
    if (!pool || !hash) return;
    let cancelled = false;
    void pool.url(hash).then((url) => {
      if (!cancelled) setResolved({ key: hash, url });
    });
    return () => {
      cancelled = true;
    };
  }, [pool, hash]);
  return key !== null && resolved?.key === key && !pool?.revoked ? resolved.url : null;
}

function writeLoginTokenStyle(css: string): void {
  let el = document.getElementById(LOGIN_THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!css) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("style");
    el.id = LOGIN_THEME_STYLE_ID;
  }
  document.head.appendChild(el);
  if (el.textContent !== css) el.textContent = css;
}

/** 登录页挂着期间套 `login.tokens`；卸载时移除。 */
export function useLoginTokenStyle(tokens: ModeTokens | null | undefined): void {
  const css = buildThemeTokenCss(tokens ?? null);
  useLayoutEffect(() => {
    writeLoginTokenStyle(css);
  }, [css]);
  useLayoutEffect(() => () => writeLoginTokenStyle(""), []);
}

/** 单测用：回到初始状态。 */
export function resetLoginThemeRuntimeForTest(): void {
  if (releaseTimer !== null) clearTimeout(releaseTimer);
  releaseTimer = null;
  refs = 0;
  guardChecked = false;
  dispose(false);
}
