import { create } from "zustand";
import { useEditorStore } from "../../../stores/editorStore";
import { isFileTab, type FileEditorTab } from "../../../stores/editorTabs";
import type { DiffBase } from "./constants";

/** 某个文件标签当前处于对比视图；`base` 为 null 表示按是否有本对话改动自动选基准。 */
export interface DiffViewEntry {
  base: DiffBase | null;
}

interface DiffViewState {
  byPath: Record<string, DiffViewEntry>;
  open: (path: string, base?: DiffBase | null) => void;
  close: (path: string) => void;
  setBase: (path: string, base: DiffBase) => void;
}

/** 与 `filePreviewModeStore` 同一口径：不区分分隔符与大小写（Windows 路径）。 */
export function diffPathKey(path: string): string {
  return path.replace(/\\/g, "/").toLocaleLowerCase();
}

/**
 * 哪些文件标签正以对比视图打开。只是本次会话的界面态，不持久化：重启后文件标签照常
 * 以编辑器打开；「并排 / 单栏」的选择另存在 UI 偏好里。
 */
export const useDiffViewStore = create<DiffViewState>()((set) => ({
  byPath: {},
  open: (path, base = null) => {
    ensureTabCloseListener();
    set((s) => ({ byPath: { ...s.byPath, [diffPathKey(path)]: { base } } }));
  },
  close: (path) =>
    set((s) => {
      const key = diffPathKey(path);
      if (!(key in s.byPath)) return s;
      const next = { ...s.byPath };
      delete next[key];
      return { byPath: next };
    }),
  setBase: (path, base) => set((s) => ({ byPath: { ...s.byPath, [diffPathKey(path)]: { base } } })),
}));

let tabCloseListenerInstalled = false;

/** 标签关掉就丢弃它的对比状态：下次再打开这个文件仍以普通编辑器开始。 */
function ensureTabCloseListener(): void {
  if (tabCloseListenerInstalled) return;
  tabCloseListenerInstalled = true;
  let lastTabs = useEditorStore.getState().tabs;
  useEditorStore.subscribe((state) => {
    if (state.tabs === lastTabs) return;
    lastTabs = state.tabs;
    const open = new Set<string>();
    for (const tab of state.tabs) if (isFileTab(tab)) open.add(diffPathKey(tab.path));
    const { byPath } = useDiffViewStore.getState();
    const stale = Object.keys(byPath).filter((key) => !open.has(key));
    if (stale.length === 0) return;
    const next = { ...byPath };
    for (const key of stale) delete next[key];
    useDiffViewStore.setState({ byPath: next });
  });
}

/** 只有已读入内容的文本文件才能进对比视图；加载中 / 出错 / 过大等仍走普通主体的提示。 */
export function canShowFileDiff(tab: FileEditorTab): boolean {
  return tab.fileKind === "text" && !tab.loading && !tab.deferred && !tab.error && !tab.oversized;
}

export function useDiffViewEntry(path: string): DiffViewEntry | undefined {
  return useDiffViewStore((s) => s.byPath[diffPathKey(path)]);
}
