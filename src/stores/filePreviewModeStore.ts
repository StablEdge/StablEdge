import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../platform/storage";
import { scopedPersistStorage } from "../platform/scopedStorage";

/** 只记最近这么多个文件的选择，避免持久化无限增长。 */
const MAX_REMEMBERED_PATHS = 300;
/** v1：preview / code；v2：增加 split（源码与预览并排）。 */
const PERSIST_VERSION = 2;

export const FILE_VIEW_MODE = {
  PREVIEW: "preview",
  CODE: "code",
  SPLIT: "split",
} as const;

export type FileViewMode = (typeof FILE_VIEW_MODE)[keyof typeof FILE_VIEW_MODE];

const DEFAULT_FILE_VIEW_MODE: FileViewMode = FILE_VIEW_MODE.PREVIEW;
const KNOWN_MODES: ReadonlySet<unknown> = new Set(Object.values(FILE_VIEW_MODE));

export function isFileViewMode(value: unknown): value is FileViewMode {
  return KNOWN_MODES.has(value);
}

function pathKey(path: string): string {
  return path.replace(/\\/g, "/").toLocaleLowerCase();
}

interface FilePreviewModeData {
  /** 没单独切过的文件按这个打开。 */
  defaultMode: FileViewMode;
  /** 单独切过、且与默认不同的文件。 */
  modeByPath: Record<string, FileViewMode>;
}

interface FilePreviewModeState extends FilePreviewModeData {
  setViewMode: (path: string, mode: FileViewMode) => void;
  /** 旧接口：只在「预览 / 源码」之间切。 */
  setPreviewing: (path: string, previewing: boolean) => void;
  /** 改默认会清掉逐文件的选择，所有文件统一按新默认打开。 */
  setDefaultMode: (mode: FileViewMode) => void;
}

/**
 * 持久化数据 → 当前形态。v0 只有 `codeByPath`；v1 起是 `defaultMode + modeByPath`，原样保留。
 * 无法识别的模式（被手改、或更高版本写入的新值）一律丢弃，按默认值打开。
 */
export function migrateFilePreviewMode(persisted: unknown, version: number): FilePreviewModeData {
  const old = (persisted ?? {}) as {
    codeByPath?: Record<string, unknown>;
    defaultMode?: unknown;
    modeByPath?: Record<string, unknown>;
  };
  if (version === 0 && old.codeByPath) {
    const modeByPath: Record<string, FileViewMode> = {};
    for (const key of Object.keys(old.codeByPath)) modeByPath[key] = FILE_VIEW_MODE.CODE;
    return { defaultMode: DEFAULT_FILE_VIEW_MODE, modeByPath };
  }
  const defaultMode = isFileViewMode(old.defaultMode) ? old.defaultMode : DEFAULT_FILE_VIEW_MODE;
  const modeByPath: Record<string, FileViewMode> = {};
  for (const [key, mode] of Object.entries(old.modeByPath ?? {})) {
    if (isFileViewMode(mode) && mode !== defaultMode) modeByPath[key] = mode;
  }
  return { defaultMode, modeByPath };
}

/** 可预览文件的「预览 / 源码 / 并排」选择：编辑器标签与临时预览窗共用一份，并跨重启保留。 */
export const useFilePreviewModeStore = create<FilePreviewModeState>()(
  persist(
    (set, get) => ({
      defaultMode: DEFAULT_FILE_VIEW_MODE,
      modeByPath: {},
      setViewMode: (path, mode) =>
        set((state) => {
          const key = pathKey(path);
          const next = { ...state.modeByPath };
          delete next[key];
          if (mode !== state.defaultMode) next[key] = mode;
          const keys = Object.keys(next);
          for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED_PATHS))) {
            delete next[stale];
          }
          return { modeByPath: next };
        }),
      setPreviewing: (path, previewing) =>
        get().setViewMode(path, previewing ? FILE_VIEW_MODE.PREVIEW : FILE_VIEW_MODE.CODE),
      setDefaultMode: (mode) => set({ defaultMode: mode, modeByPath: {} }),
    }),
    {
      name: PERSIST_KEY.FILE_PREVIEW_MODE_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      version: PERSIST_VERSION,
      migrate: (persisted, version) =>
        migrateFilePreviewMode(persisted, version) as FilePreviewModeState,
    },
  ),
);

function modeOf(state: FilePreviewModeData, path: string): FileViewMode {
  const mode = state.modeByPath[pathKey(path)] ?? state.defaultMode;
  return isFileViewMode(mode) ? mode : DEFAULT_FILE_VIEW_MODE;
}

/** 非 React 场景（事件回调）切换文件的视图模式。 */
export function setFileViewMode(path: string, mode: FileViewMode): void {
  useFilePreviewModeStore.getState().setViewMode(path, mode);
}

/** 非 React 场景（快捷键回调）读取文件当前的视图模式。 */
export function getFileViewMode(path: string): FileViewMode {
  return modeOf(useFilePreviewModeStore.getState(), path);
}

/** 文件当前的视图模式；没有路径时按默认值。 */
export function useFileViewMode(path: string | null | undefined): FileViewMode {
  return useFilePreviewModeStore((s) => (path ? modeOf(s, path) : s.defaultMode));
}

/** 旧接口：并排也算在显示预览。 */
export function useFilePreviewing(path: string | null | undefined): boolean {
  return useFilePreviewModeStore((s) => !path || modeOf(s, path) !== FILE_VIEW_MODE.CODE);
}
