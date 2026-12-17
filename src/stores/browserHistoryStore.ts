/**
 * 内嵌浏览器的**全局访问历史**（跨标签、跨重启）。
 *
 * 与 `editorTabs` 里每标签的前进/后退栈不同：这里是一份去重后的"最近访问网页"
 * 列表，供历史面板搜索 / 点击重开。仅记录 `http(s)` 网页；`about:` / `file:` /
 * `data:` 不入册。经 Host `browser_history.db` 持久化；访问次数由 Host 同步写入
 * 独立的 `browser_stats.db`。
 *
 * 捕获点：`browserTabActions` 在打开 / 地址栏导航 / 页面内跳转时调用 `record`。
 */
import { create } from "zustand";
import { captureAccountScopeToken } from "../platform/accountScope";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { BROWSER_HISTORY_MAX } from "../components/editor/constants";
import { errMsg } from "./editorPersistence";

/** 一条浏览历史。`ts` 为最近访问时间戳（ms）。 */
export interface BrowserHistoryEntry {
  url: string;
  title: string;
  ts: number;
}

/** 一条浏览频次统计。 */
export interface BrowserVisitStat {
  url: string;
  title: string;
  visitCount: number;
  lastVisited: number;
  typedCount?: number;
}

interface BrowserHistoryState {
  entries: BrowserHistoryEntry[];
  stats: BrowserVisitStat[];
  loaded: boolean;
  load: () => Promise<void>;
  loadStats: () => Promise<void>;
  record: (url: string, title: string) => void;
  recordTyped: (url: string, title: string) => void;
  /** 失败时记日志并 reject，调用方（设置页清除）据此提示用户；内存态已先清空。 */
  clear: () => Promise<void>;
}

/** 仅记录 http/https 网页访问；about:/file:/data: 不进全局历史。 */
function isRecordable(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** 按 URL 合并两组历史，同 URL 取较新 ts，整体按时间倒序并截断到上限。 */
function mergeByUrl(
  a: readonly BrowserHistoryEntry[],
  b: readonly BrowserHistoryEntry[],
): BrowserHistoryEntry[] {
  const map = new Map<string, BrowserHistoryEntry>();
  for (const e of [...a, ...b]) {
    const ex = map.get(e.url);
    if (!ex || e.ts > ex.ts) map.set(e.url, e);
  }
  return [...map.values()].sort((x, y) => y.ts - x.ts).slice(0, BROWSER_HISTORY_MAX);
}

function parseEntries(raw: string): BrowserHistoryEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const loaded: BrowserHistoryEntry[] = [];
  for (const it of parsed) {
    if (it && typeof it === "object" && typeof (it as { url?: unknown }).url === "string") {
      const e = it as { url: string; title?: unknown; ts?: unknown };
      loaded.push({
        url: e.url,
        title: typeof e.title === "string" ? e.title : e.url,
        ts: typeof e.ts === "number" ? e.ts : 0,
      });
    }
  }
  return loaded;
}

function parseStats(raw: string): BrowserVisitStat[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const loaded: BrowserVisitStat[] = [];
  for (const it of parsed) {
    if (!it || typeof it !== "object") continue;
    const row = it as {
      url?: unknown;
      title?: unknown;
      visitCount?: unknown;
      lastVisited?: unknown;
      typedCount?: unknown;
    };
    if (typeof row.url !== "string") continue;
    loaded.push({
      url: row.url,
      title: typeof row.title === "string" ? row.title : row.url,
      visitCount: typeof row.visitCount === "number" ? row.visitCount : 0,
      lastVisited: typeof row.lastVisited === "number" ? row.lastVisited : 0,
      typedCount: typeof row.typedCount === "number" ? row.typedCount : 0,
    });
  }
  return loaded;
}

export const useBrowserHistoryStore = create<BrowserHistoryState>()((set, get) => ({
  entries: [],
  stats: [],
  loaded: false,

  load: async () => {
    if (get().loaded) return;
    set({ loaded: true });
    let raw: string;
    try {
      raw = await invokeCmd(CMD.BROWSER_HISTORY_LIST, { limit: BROWSER_HISTORY_MAX });
    } catch (e) {
      logger.error(`加载浏览历史失败: ${errMsg(e)}`);
      return;
    }
    // 合并 load 期间可能已 record 的内存项，避免覆盖丢失。
    set((s) => ({ entries: mergeByUrl(s.entries, parseEntries(raw)) }));
    void get().loadStats();
  },

  loadStats: async () => {
    let raw: string;
    try {
      raw = await invokeCmd(CMD.BROWSER_VISIT_STATS_LIST, { limit: BROWSER_HISTORY_MAX });
    } catch (e) {
      logger.error(`加载浏览统计失败: ${errMsg(e)}`);
      return;
    }
    set({ stats: parseStats(raw) });
  },

  record: (url, title) => {
    if (!isRecordable(url)) return;
    const entry: BrowserHistoryEntry = { url, title: title || url, ts: Date.now() };
    const next = [entry, ...get().entries.filter((e) => e.url !== url)].slice(
      0,
      BROWSER_HISTORY_MAX,
    );
    const stat = get().stats.find((s) => s.url === url);
    const stats = [
      {
        url,
        title: entry.title,
        visitCount: (stat?.visitCount ?? 0) + 1,
        lastVisited: entry.ts,
        typedCount: stat?.typedCount ?? 0,
      },
      ...get().stats.filter((s) => s.url !== url),
    ].sort((a, b) => b.visitCount - a.visitCount || b.lastVisited - a.lastVisited);
    set({ entries: next, stats });
    invokeCmd(CMD.BROWSER_HISTORY_RECORD, { url, title: entry.title, ts: entry.ts }).catch((e) =>
      logger.error(`保存浏览历史失败: ${errMsg(e)}`),
    );
  },

  recordTyped: (url, title) => {
    if (!isRecordable(url)) return;
    const entry: BrowserHistoryEntry = { url, title: title || url, ts: Date.now() };
    const next = [entry, ...get().entries.filter((e) => e.url !== url)].slice(
      0,
      BROWSER_HISTORY_MAX,
    );
    const stat = get().stats.find((s) => s.url === url);
    const stats = [
      {
        url,
        title: entry.title,
        visitCount: (stat?.visitCount ?? 0) + 1,
        lastVisited: entry.ts,
        typedCount: (stat?.typedCount ?? 0) + 1,
      },
      ...get().stats.filter((s) => s.url !== url),
    ].sort((a, b) => b.visitCount - a.visitCount || b.lastVisited - a.lastVisited);
    set({ entries: next, stats });
    invokeCmd(CMD.BROWSER_HISTORY_RECORD, {
      url,
      title: entry.title,
      ts: entry.ts,
      typed: true,
    }).catch((e) => logger.error(`保存浏览历史失败: ${errMsg(e)}`));
  },

  clear: () => {
    // 宿主 `browser_history_clear` 同时清空 `browser_history` 与
    // `browser_visit_stats` 两张表（见 commands::tap_data 模块文档），内存态
    // 一并清空，避免"已清空历史"但主页常访推荐仍显示旧统计的不一致观感。
    set({ entries: [], stats: [] });
    const scopeToken = captureAccountScopeToken();
    if (!scopeToken) return Promise.resolve();
    return invokeCmd(CMD.BROWSER_HISTORY_CLEAR, { scopeToken }).then(
      () => undefined,
      (e: unknown) => {
        logger.error(`清空浏览历史失败: ${errMsg(e)}`);
        throw e;
      },
    );
  },
}));
