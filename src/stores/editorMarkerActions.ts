/**
 * 编辑器诊断标记（错误 / 警告计数）动作切片（从 `editorStore` 拆出，控制单文件体量）。
 *
 * 计数与文件 model 生命周期解耦：关标签后文件树仍保留红/黄标，直到下次刷新。
 * 计数变化时防抖落库（`persistMarkers`），重启后由 `loadPersistedErrors` 恢复。
 */
import { PREF_KEY_EDITOR_ERRORS, PREF_KEY_EDITOR_WARNINGS } from "../components/editor/constants";
import { persistMarkers, loadPersistedCounts } from "./editorPersistence";

/** 编辑器诊断标记动作子集（并入 `EditorState`）。 */
export interface MarkerActions {
  setFileErrors: (path: string, count: number) => void;
  setFileMarkers: (path: string, errors: number, warnings: number) => void;
  loadPersistedErrors: () => Promise<void>;
}

// 仅依赖宿主 store 中本切片实际读写的字段，避免反向 import `EditorState`
// 造成 editorStore ↔ editorMarkerActions 循环依赖（方案 §6 单向依赖）。
interface MarkerActionsStore {
  errorsByPath: Record<string, number>;
  warningsByPath: Record<string, number>;
  setFileMarkers: (path: string, errors: number, warnings: number) => void;
}
type Set = (
  updater: Partial<MarkerActionsStore> | ((s: MarkerActionsStore) => Partial<MarkerActionsStore>),
) => void;
type Get = () => MarkerActionsStore;

/** 在不可变 map 上设置/清除某路径的计数；返回新 map 与是否变化。 */
function withCount(
  map: Record<string, number>,
  path: string,
  count: number,
): { map: Record<string, number>; changed: boolean } {
  const current = map[path] ?? 0;
  if (count <= 0) {
    if (current === 0) return { map, changed: false };
    const next = { ...map };
    delete next[path];
    return { map: next, changed: true };
  }
  if (current === count) return { map, changed: false };
  return { map: { ...map, [path]: count }, changed: true };
}

/** 构造诊断标记动作切片，复用宿主 store 的 set/get。 */
export function createMarkerActions(set: Set, get: Get): MarkerActions {
  return {
    setFileErrors: (path, count) => {
      get().setFileMarkers(path, count, get().warningsByPath[path] ?? 0);
    },

    setFileMarkers: (path, errors, warnings) => {
      let changed = false;
      set((s) => {
        const err = withCount(s.errorsByPath, path, errors);
        const warn = withCount(s.warningsByPath, path, warnings);
        changed = err.changed || warn.changed;
        if (!changed) return s;
        return { errorsByPath: err.map, warningsByPath: warn.map };
      });
      if (changed) persistMarkers(get().errorsByPath, get().warningsByPath);
    },

    loadPersistedErrors: async () => {
      const [errors, warnings] = await Promise.all([
        loadPersistedCounts(PREF_KEY_EDITOR_ERRORS, "错误"),
        loadPersistedCounts(PREF_KEY_EDITOR_WARNINGS, "警告"),
      ]);
      // 已被本会话实时刷新的条目（fresh）优先，恢复值仅补未覆盖的路径。
      set((s) => ({
        errorsByPath: { ...errors, ...s.errorsByPath },
        warningsByPath: { ...warnings, ...s.warningsByPath },
      }));
    },
  };
}
