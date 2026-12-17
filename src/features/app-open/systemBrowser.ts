/**
 * 系统默认浏览器的身份与图标（`fs_default_browser`）的前端缓存。
 *
 * 宿主那边一次调用要走 shell 关联查询 + 图标提取，不能每开一次右键菜单就重来：
 * 这里按 TTL 缓存一份，过期后在后台刷新，菜单永远先用缓存值渲染，不会卡在"正在
 * 加载"上。用户换了默认浏览器，最多 TTL 之后跟上。
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { SystemBrowserInfo } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

/** 多久重查一次默认浏览器。 */
export const SYSTEM_BROWSER_CACHE_TTL_MS = 10 * 60 * 1000;

interface SystemBrowserState {
  browser: SystemBrowserInfo | null;
  /** 上次成功回源的时间戳（0 = 还没查过）。 */
  fetchedAt: number;
}

export const useSystemBrowserStore = create<SystemBrowserState>(() => ({
  browser: null,
  fetchedAt: 0,
}));

let refreshing: Promise<void> | null = null;

/**
 * 过期才回源；同一时刻只发一个请求。失败保留旧值，等下一次过期再试，
 * 不让菜单因为一次查询失败退回通用图标。
 */
export function refreshSystemBrowser(force = false): void {
  const { fetchedAt } = useSystemBrowserStore.getState();
  if (!force && Date.now() - fetchedAt < SYSTEM_BROWSER_CACHE_TTL_MS) return;
  if (refreshing) return;
  refreshing = invokeCmd(CMD.FS_DEFAULT_BROWSER)
    .then((browser) => {
      useSystemBrowserStore.setState({ browser, fetchedAt: Date.now() });
    })
    .catch((error: unknown) => {
      logger.warn("fs_default_browser failed:", error);
    })
    .finally(() => {
      refreshing = null;
    });
}

/** 读缓存的默认浏览器；挂载时按 TTL 触发一次后台刷新。 */
export function useSystemBrowser(): SystemBrowserInfo | null {
  const browser = useSystemBrowserStore((s) => s.browser);
  useEffect(() => {
    refreshSystemBrowser();
  }, []);
  return browser;
}

/** 仅供单测：丢掉"正在刷新"的模块级标记，让用例之间不共享 Promise。 */
export function __resetSystemBrowserForTests(): void {
  refreshing = null;
}
