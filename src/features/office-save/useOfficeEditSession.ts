/**
 * PPTX / DOCX / XLSX 编辑器共用的编辑会话：解析 → 本地改动 → 未保存标记 → 草稿缓存 → 人工保存。
 *
 * - 未保存标记：有改动时置 dirty，并把草稿写入 `officeDraftStore`；卸载时**不清** dirty
 *   （切标签会卸载组件，草稿留在缓存里，切回来恢复）。
 * - 重新挂载时优先恢复草稿；磁盘内容变化（保存 / 恢复版本 / 外部重载）时以磁盘为准重新解析。
 * - 保存：先让正在编辑的段落失焦提交（随后把焦点还给编辑器），再按最新 ChangeSet 调宿主保存命令。
 * - 立即写入（docx 接受 / 拒绝、批注）：调用方自己写盘后用 `noteWritten` 登记、`rebase` 换基线。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { OfficeChangeSet } from "../../generated/commands";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import { OFFICE_EDITOR_ATTR, OFFICE_SAVE_SHORTCUT_KEY, type OfficeDocKind } from "./constants";
import { flushOfficeEditing } from "./flushOfficeEditing";
import { captureOfficeFocus, restoreOfficeFocus } from "./officeEditorFocus";
import { clearOfficeDraft, getOfficeDraft, putOfficeDraft } from "./officeDraftStore";
import {
  describeOfficeSaveError,
  saveOfficeDocument,
  type OfficeSaveResult,
} from "./officeSaveService";

/** 保存结果：`result` 为 null 表示没有可保存的改动；失败时带用户可读原因。 */
export type OfficeSaveOutcome =
  | { ok: true; result: OfficeSaveResult | null }
  | { ok: false; error: string };

/** 一次保存的前后字节与保存前的未保存模型（编辑器的撤销栈据此登记保存点）。 */
export interface OfficeSavedPoint<M> {
  before: string;
  after: string;
  dirtyModel: M;
}

export interface OfficeEditSessionOptions<M> {
  path: string;
  kind: OfficeDocKind;
  dataUrl: string | null;
  /**
   * 解析 data URL 为模型（返回值作为 original）。hint 是内容与这份字节相同的上一个模型
   * （保存后重新解析时是保存前的模型），用来沿用块的稳定 key（docx）；外部重载时为 null。
   */
  load: (dataUrl: string, hint?: M | null) => Promise<M>;
  /** 复制一份可编辑模型（original 与 model 不能共享引用）。 */
  clone: (model: M) => M;
  buildChangeSet: (original: M, model: M) => OfficeChangeSet;
  /** 没有 data URL 时的提示文案。 */
  noBinaryMessage: string;
  /** 按磁盘字节解析出新模型（非草稿恢复、非本会话自己写出）后回调，用于重置页码、选区等界面态。 */
  onLoaded?: (model: M, dataUrl: string) => void;
  /** 保存成功、换好基线后回调（没有改动、未真正写盘时不回调）。 */
  onSaved?: (saved: OfficeSavedPoint<M>) => void;
  /** original 换成了某份字节的模型（加载、恢复草稿、保存、rebase）后回调；docx 据此登记每份字节的 key。 */
  onBaseline?: (dataUrl: string, original: M) => void;
  /** 保存后是否按磁盘新内容重新解析（如 docx 修订式编辑：本地模拟的修订要换成真实的）。 */
  reloadAfterSave?: (changeSet: OfficeChangeSet) => boolean;
}

export function useOfficeEditSession<M>(options: OfficeEditSessionOptions<M>) {
  const { path, kind, dataUrl, noBinaryMessage } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [original, setOriginal] = useState<M | null>(null);
  const [model, setModel] = useState<M | null>(null);
  const [baseDataUrl, setBaseDataUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const modifiedMs = useEditorStore((s) => {
    const tab = s.tabs.find((t) => isFileTab(t) && t.path === path);
    return tab && isFileTab(tab) ? tab.modifiedMs : null;
  });
  /** 本会话刚保存写出的磁盘状态：标签更新到这份时不必重新解析。 */
  const savedRef = useRef<{ dataUrl: string; modifiedMs: number | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const saved = savedRef.current;
    if (saved && saved.dataUrl === dataUrl && saved.modifiedMs === modifiedMs) return;
    savedRef.current = null;
    setError("");
    setSaveError("");
    const draft = getOfficeDraft<M>(path, kind);
    // 草稿只在磁盘没变时才可信：保存过 / 恢复过版本 / 强制重载后草稿已被清除。
    if (draft && draft.dataUrl === dataUrl) {
      setOriginal(draft.original);
      setModel(draft.model);
      setBaseDataUrl(draft.dataUrl);
      optionsRef.current.onBaseline?.(draft.dataUrl, draft.original);
      return;
    }
    clearOfficeDraft(path);
    setOriginal(null);
    setModel(null);
    setBaseDataUrl(dataUrl);
    if (!dataUrl) {
      setError(noBinaryMessage);
      return;
    }
    void optionsRef.current
      .load(dataUrl)
      .then((parsed) => {
        if (cancelled) return;
        setOriginal(parsed);
        setModel(optionsRef.current.clone(parsed));
        optionsRef.current.onBaseline?.(dataUrl, parsed);
        optionsRef.current.onLoaded?.(parsed, dataUrl);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // noBinaryMessage 随语言变化，不应触发重新解析。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, kind, dataUrl, modifiedMs]);

  const changeSet = useMemo(
    () => (original && model ? optionsRef.current.buildChangeSet(original, model) : null),
    [original, model],
  );
  const pendingCount = changeSet?.ops.length ?? 0;

  // 有改动 → 标脏 + 存草稿；改回原样 → 清。卸载时不清（切标签要保留）。
  useEffect(() => {
    if (!changeSet || !original || !model || !baseDataUrl) return;
    if (changeSet.ops.length === 0) {
      clearOfficeDraft(path);
      markFileTabDirty(path, false);
      return;
    }
    const evicted = putOfficeDraft(path, {
      kind,
      original,
      model,
      dataUrl: baseDataUrl,
      changeSet,
    });
    for (const p of evicted) markFileTabDirty(p, false);
    markFileTabDirty(path, true);
  }, [path, kind, changeSet, original, model, baseDataUrl]);

  const stateRef = useRef({ changeSet, original, model, baseDataUrl, saving });
  stateRef.current = { changeSet, original, model, baseDataUrl, saving };

  /** 登记「本会话刚写出的磁盘状态」：标签更新到这份时不再整份重新解析。 */
  const noteWritten = useCallback((written: OfficeSaveResult) => {
    savedRef.current = { dataUrl: written.dataUrl, modifiedMs: written.modifiedMs };
  }, []);

  /** 换基线：给了 parsed 就以它为新的 original / model（丢弃本地改动）；只给 dataUrl 时只换字节基线。 */
  const rebase = useCallback((nextDataUrl: string, parsed?: M) => {
    setBaseDataUrl(nextDataUrl);
    const nextOriginal = parsed === undefined ? stateRef.current.original : parsed;
    stateRef.current = { ...stateRef.current, baseDataUrl: nextDataUrl, original: nextOriginal };
    if (nextOriginal) optionsRef.current.onBaseline?.(nextDataUrl, nextOriginal);
    if (parsed === undefined) return;
    setOriginal(parsed);
    setModel(optionsRef.current.clone(parsed));
  }, []);

  const save = useCallback(async (): Promise<OfficeSaveOutcome> => {
    // 失焦提交会让焦点掉到页面上：提交完、保存完各还一次，编辑器里的快捷键才接着能用。
    const focus = captureOfficeFocus();
    await flushOfficeEditing();
    restoreOfficeFocus(focus);
    const { changeSet: latest, model: current, baseDataUrl: base, saving: busy } = stateRef.current;
    if (!latest || latest.ops.length === 0 || !current || !base) return { ok: true, result: null };
    if (busy) return { ok: false, error: "" };
    setSaving(true);
    setSaveError("");
    try {
      // 先登记「刚写出的磁盘状态」再让标签更新，避免刚保存完又整份重新解析。
      const result = await saveOfficeDocument(
        { path, kind, dataUrl: base, changeSet: latest },
        noteWritten,
      );
      const reload = optionsRef.current.reloadAfterSave?.(latest) ?? false;
      const parsed = reload
        ? await optionsRef.current.load(result.dataUrl, current).catch(() => null)
        : null;
      rebase(result.dataUrl, parsed ?? current);
      optionsRef.current.onSaved?.({ before: base, after: result.dataUrl, dirtyModel: current });
      return { ok: true, result };
    } catch (err) {
      const error = describeOfficeSaveError(err);
      setSaveError(error);
      return { ok: false, error };
    } finally {
      setSaving(false);
      restoreOfficeFocus(focus);
    }
  }, [path, kind, noteWritten, rebase]);

  /** 挂在编辑器根节点：Ctrl/Cmd+S 只在焦点位于本编辑器内时生效。 */
  const onKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== OFFICE_SAVE_SHORTCUT_KEY) return;
      event.preventDefault();
      event.stopPropagation();
      void save();
    },
    [save],
  );

  return {
    original,
    model,
    setModel,
    error,
    changeSet,
    pendingCount,
    dirty: pendingCount > 0,
    saving,
    saveError,
    save,
    baseDataUrl,
    noteWritten,
    rebase,
    /** 展开到编辑器根节点：标记属性 + 编辑器内 Ctrl/Cmd+S。 */
    containerProps: { [OFFICE_EDITOR_ATTR]: "", onKeyDownCapture },
  };
}
