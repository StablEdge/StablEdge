/**
 * 新增提醒在输入框上方提示条里的条目（系统通知方案第 3 节）：窗口在前台、没在看那一处、而且提示条
 * 此刻在屏幕上时，提醒进这里，和同事条目合在一条提示条里显示。
 *
 * 只在内存里，登出时由 `resetUserStores` 清空。点「查看」、标已读、或对应的事已处理（问题答了、
 * 通知处理了）时移除。
 */
import { create } from "zustand";
import type { DesktopNotifyTarget } from "../../platform/notification";
import type { ColleagueNotifyEvent } from "../collab/colleague-notify/notifyRules";
import { OS_STRIP_ENTRY_MAX } from "./osNotifyConstants";

export interface OsStripEntry {
  /** 提醒的唯一键（同一件事更新时不变）。 */
  key: string;
  kind: ColleagueNotifyEvent;
  /** 从哪来：对话标题、渠道联系人；没有是空串，界面按种类兜底。 */
  source: string;
  /** 什么事：问题、来信摘要、通知标题。只当纯文本显示。 */
  text: string;
  at: number;
  /** 点「查看」去哪，和系统通知点击同一个目标。 */
  target: DesktopNotifyTarget;
  /** 到达标记：同一件事内容变了（如来信条数）会变，提示条据此判断有没有新到达。 */
  stamp: string;
}

interface OsStripState {
  entries: readonly OsStripEntry[];
  /** 同一个 key 原地替换，放到最前；超出上限丢最旧的。 */
  put: (entry: OsStripEntry) => void;
  remove: (keys: readonly string[]) => void;
  reset: () => void;
}

const EMPTY: readonly OsStripEntry[] = [];

export const useOsStripStore = create<OsStripState>()((set) => ({
  entries: EMPTY,
  put: (entry) =>
    set((state) => ({
      entries: [entry, ...state.entries.filter((row) => row.key !== entry.key)].slice(
        0,
        OS_STRIP_ENTRY_MAX,
      ),
    })),
  remove: (keys) =>
    set((state) => {
      const drop = new Set(keys);
      const entries = state.entries.filter((row) => !drop.has(row.key));
      return entries.length === state.entries.length ? state : { entries };
    }),
  reset: () => set({ entries: EMPTY }),
}));
