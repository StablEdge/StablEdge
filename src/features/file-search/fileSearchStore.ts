import { create } from "zustand";

import {
  FILE_SEARCH_CONTEXT_LINES,
  FILE_SEARCH_DEFAULT_EXCLUDES,
  FILE_SEARCH_MODE_CONTENT,
  FILE_SEARCH_RESULT_LIMIT,
  type FileSearchMode,
} from "./constants";

export interface FileSearchMatch {
  path: string;
  line: number;
  column: number;
  endColumn: number;
  preview: string;
  matchText: string;
}

export interface FileSearchFileGroup {
  path: string;
  matches: FileSearchMatch[];
}

export interface ReplacePreviewFile {
  path: string;
  matchCount: number;
  contentHash: string;
  mtimeMs: number;
  previewDiffLines: string[];
  selected: boolean;
}

/** 单个工作区的搜索状态（查询条件 + 结果 + 替换预览）。 */
export interface FileSearchSlice {
  query: string;
  replacement: string;
  replaceExpanded: boolean;
  filtersExpanded: boolean;
  mode: FileSearchMode;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
  searching: boolean;
  searchId: string | null;
  status: string | null;
  degraded: boolean;
  files: FileSearchFileGroup[];
  matchCount: number;
  error: string | null;
  replacePreview: ReplacePreviewFile[] | null;
  replaceToken: string | null;
  replacing: boolean;
  replaceSummary: string | null;
  /** 每次打开搜索视图自增：据此重新聚焦并全选搜索框。 */
  focusNonce: number;
}

interface FileSearchStore {
  /**
   * 搜索视图是否顶替文件树占据文件栏（VS Code 侧边栏视图切换语义，全局单例）。
   *
   * 文件栏同时只有一个，所以这里不按工作区分；查询状态才按工作区分片。
   */
  open: boolean;
  /** 按工作区 uuid 分片；无激活工作区（全局工作区）用 `NO_WORKSPACE_KEY`。 */
  byWorkspace: Record<string, FileSearchSlice>;
  openView: (workspaceUuid: string | null) => void;
  closeView: () => void;
  patch: (workspaceUuid: string | null, patch: Partial<FileSearchSlice>) => void;
  getSlice: (workspaceUuid: string | null) => FileSearchSlice;
}

/** 无激活工作区（全局工作区）时的分片键。 */
export const NO_WORKSPACE_KEY = "__none__";

export function fileSearchKey(workspaceUuid: string | null): string {
  return workspaceUuid ?? NO_WORKSPACE_KEY;
}

export const EMPTY_FILE_SEARCH_SLICE: FileSearchSlice = {
  query: "",
  replacement: "",
  replaceExpanded: false,
  filtersExpanded: false,
  mode: FILE_SEARCH_MODE_CONTENT,
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  include: "",
  exclude: FILE_SEARCH_DEFAULT_EXCLUDES.join(", "),
  searching: false,
  searchId: null,
  status: null,
  degraded: false,
  files: [],
  matchCount: 0,
  error: null,
  replacePreview: null,
  replaceToken: null,
  replacing: false,
  replaceSummary: null,
  focusNonce: 0,
};

const EMPTY = EMPTY_FILE_SEARCH_SLICE;

// 缺省必须回退到模块级稳定引用：`{ ...EMPTY }` 每次新建对象，一旦被当作 zustand
// selector 使用，useSyncExternalStore 就会认为快照永远在变，直接触发
// "Maximum update depth exceeded"。
function ensure(map: Record<string, FileSearchSlice>, key: string): FileSearchSlice {
  return map[key] ?? EMPTY;
}

export const useFileSearchStore = create<FileSearchStore>((set, get) => ({
  open: false,
  byWorkspace: {},

  // 已打开时再次触发（重复按 Ctrl+F）不重置查询，只自增 focusNonce 让输入框重新
  // 聚焦全选——否则用户会以为快捷键失效。
  openView: (workspaceUuid) =>
    set((s) => {
      const key = fileSearchKey(workspaceUuid);
      const prev = ensure(s.byWorkspace, key);
      return {
        open: true,
        byWorkspace: { ...s.byWorkspace, [key]: { ...prev, focusNonce: prev.focusNonce + 1 } },
      };
    }),

  closeView: () => set({ open: false }),

  patch: (workspaceUuid, patch) =>
    set((s) => {
      const key = fileSearchKey(workspaceUuid);
      return {
        byWorkspace: { ...s.byWorkspace, [key]: { ...ensure(s.byWorkspace, key), ...patch } },
      };
    }),

  getSlice: (workspaceUuid) => ensure(get().byWorkspace, fileSearchKey(workspaceUuid)),
}));

export function parseGlobList(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export { FILE_SEARCH_RESULT_LIMIT, FILE_SEARCH_CONTEXT_LINES };
