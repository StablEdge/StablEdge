/**
 * Canvas Excel 的编辑控制器（设计 11.1 / 11.2，批 2）：每个会话一套收发层（XlsxSessionEdit）+ 撤销 / 草稿（XlsxEditHistory）。
 * - 有改动：标签标未保存，草稿（压好的 ChangeSet + 撤销栈）写进 officeDraftStore；切走标签会话会关，切回来新会话按草稿重放。
 * - 保存：按路径保存（saveXlsxByPath，base_hash = 底稿指纹），成功后重开会话换成新底稿（草稿已清空，不重放）。
 *   结构类 op 的撤销在保存后失效（用户 11-20 定，写进验收说明）。
 * - 会话丢了：句柄读块时自己重开会发 onReopen，这里交给收发层重放；edit 回包发现时经 reopen() 重开。
 * - 磁盘被别处改了（0.4.5 Canvas 设默认 A 线）：
 *   保存时宿主报 BASE_CHANGED → 取消 / 载入新版本 / 仍然保存（不核指纹再存一次）；
 *   开着时变了（useXlsxDiskChange）→ 没草稿原地重开，有草稿问 载入新版 / 保留我的；
 *   切走期间变了（草稿底稿对不上新文件）→ 问，保留就把草稿重放到新版本上。载入新版 = 清撤销和草稿后原地重开。
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";

import type { XlsxEditResult, XlsxRange } from "../../generated/commands";
import { tEditor } from "../../i18n/t";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { OFFICE_DOC_KIND } from "../office-save/constants";
import { flushOfficeEditing } from "../office-save/flushOfficeEditing";
import { captureOfficeFocus, restoreOfficeFocus } from "../office-save/officeEditorFocus";
import {
  clearOfficeDraft,
  getOfficeSessionDraft,
  hasOfficeDraft,
  putOfficeDraft,
} from "../office-save/officeDraftStore";
import { describeOfficeSaveError, saveXlsxByPath } from "../office-save/officeSaveService";
import { OFFICE_SAVE_CONFLICT_CHOICE } from "../office-save/officeSaveConflict";
import { ERROR_CODE } from "../../platform/errorCodes";
import { isErrorCode } from "../../platform/invoke";
import { clearRangesOps } from "./data/cellCommit";
import { XlsxCellDraftStore } from "./data/cellDraft";
import { buildChangeSet } from "./data/changeSetCompact";
import { applyEditResult } from "./data/editResultEffects";
import { cutSelection } from "./interaction/clipboardCut";
import type { XlsxOfficeOp } from "./data/editOps";
import {
  EMPTY_EDIT_HISTORY,
  XlsxEditHistory,
  type XlsxEditHistoryState,
} from "./data/xlsxEditHistory";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import { XlsxSessionEdit } from "./data/xlsxSessionEdit";
import { dropUndoHistory } from "./data/undoStack";
import type { XlsxGridApi } from "./ui/gridTypes";
import type { XlsxEditing } from "./ui/xlsxEditContext";
import { useXlsxDiskChange } from "./useXlsxDiskChange";
import {
  XLSX_EXTERNAL_CHANGE_CHOICE,
  XLSX_EXTERNAL_CHANGE_KIND,
  askXlsxExternalChange,
  askXlsxSaveConflict,
  type XlsxExternalChangeChoice,
} from "./xlsxConflictPrompts";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type EditCore = {
  edit: XlsxSessionEdit;
  history: XlsxEditHistory;
  /** 从草稿恢复了改动，新会话要先重放一遍。 */
  restored: boolean;
  /** 重放前的决定：草稿底稿不是这次打开的文件时问用户；同一个 core 只问一次（StrictMode 重跑 effect 共用）。 */
  decideRestore: () => Promise<XlsxExternalChangeChoice>;
  draft: XlsxCellDraftStore;
};

function createEditCore(
  path: string,
  session: XlsxSessionHandle,
  gridApiRef: RefObject<XlsxGridApi | null>,
): EditCore {
  const saved = getOfficeSessionDraft<XlsxEditHistoryState>(path, OFFICE_DOC_KIND.XLSX);
  const stale = saved !== null && saved.baseHash !== session.fileHash;
  // 磁盘在草稿之后被别处改过：草稿日志要重放到新底稿上（用户选保留时），旧底稿上的撤销步不再可靠，丢掉
  const initial = !saved
    ? EMPTY_EDIT_HISTORY
    : stale
      ? { ...saved.payload, stack: dropUndoHistory(saved.payload.stack) }
      : saved.payload;
  let history: XlsxEditHistory | null = null;
  const edit = new XlsxSessionEdit({
    sessionId: () => session.sessionId,
    initialRev: session.rev,
    blockCache: session.blockCache,
    reopen: (goneSessionId) => session.reopen(goneSessionId),
    replayOps: () => history?.replayOps() ?? [],
    clearClipboardMark: () => gridApiRef.current?.setClipboardMark(null),
    onResult: (result) => applyEditResult(session, result),
  });
  history = new XlsxEditHistory(edit, initial);
  let decision: Promise<XlsxExternalChangeChoice> | null = null;
  const keep = XLSX_EXTERNAL_CHANGE_CHOICE.KEEP_MINE;
  return {
    edit,
    history,
    restored: initial !== EMPTY_EDIT_HISTORY,
    decideRestore: () =>
      (decision ??= stale
        ? askXlsxExternalChange(path, XLSX_EXTERNAL_CHANGE_KIND.AWAY)
        : Promise.resolve(keep)),
    draft: new XlsxCellDraftStore(),
  };
}

export type XlsxEditController = {
  editing: XlsxEditing;
  dirty: boolean;
  saving: boolean;
  saveError: string;
  /** 最近一次编辑失败的提示；下一次成功的编辑清掉。 */
  editError: string;
};

/** enabled=false（只读入口）：不重放、不碰草稿和未保存标记，编辑能力也不会交给网格。 */
export function useXlsxEditController(
  path: string,
  session: XlsxSessionHandle,
  gridApiRef: RefObject<XlsxGridApi | null>,
  enabled: boolean,
): XlsxEditController {
  const core = useMemo(
    () => createEditCore(path, session, gridApiRef),
    [path, session, gridApiRef],
  );
  const historyState = useSyncExternalStore(core.history.subscribe, core.history.getState);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [editError, setEditError] = useState("");

  const fail = useCallback((error: unknown) => {
    setEditError(tEditor("office.xlsxCanvas.editFailed", { detail: messageOf(error) }));
  }, []);

  // 载入磁盘新版本：清撤销和草稿（下面的草稿 effect 跟着清未保存标记），再原地重开——滚动和选区不动
  const reloadFromDisk = useCallback(async () => {
    await core.history.reset();
    await session.reopen();
  }, [core, session]);

  useEffect(() => {
    if (!enabled) return undefined;
    const stop = session.onReopen((open) => void core.edit.handleReopen(open).catch(fail));
    if (core.restored) {
      // 同一个打开结果只重放一次（XlsxSessionEdit 内去重），StrictMode 重跑 effect 不会发两遍
      void core
        .decideRestore()
        .then((choice) =>
          choice === XLSX_EXTERNAL_CHANGE_CHOICE.KEEP_MINE
            ? core.edit.handleReopen(session.open)
            : core.history.reset(),
        )
        .catch(fail);
    }
    // 不在这里 dispose：StrictMode 会先卸再装，dispose 过的收发层不能再用；卸载后至多剩一次轮询，失败不报
    return stop;
  }, [core, enabled, fail, session]);

  // 开着时磁盘被别处改了：没草稿（含只读入口、草稿已被版本恢复 / 关闭确认丢弃）直接重开，有草稿先问
  const onDiskChange = useCallback(() => {
    const hasDraft = core.history.isDirty() && hasOfficeDraft(path);
    const decide = hasDraft
      ? askXlsxExternalChange(path, XLSX_EXTERNAL_CHANGE_KIND.LIVE)
      : Promise.resolve(XLSX_EXTERNAL_CHANGE_CHOICE.LOAD_NEW);
    void decide
      .then((choice) =>
        choice === XLSX_EXTERNAL_CHANGE_CHOICE.LOAD_NEW ? reloadFromDisk() : undefined,
      )
      .catch(fail);
  }, [core, fail, path, reloadFromDisk]);
  const { ack, ackDisk } = useXlsxDiskChange({
    path,
    session,
    busy: saving,
    onChange: onDiskChange,
  });

  // 有改动 → 标未保存 + 存草稿；撤销回保存点 → 清。卸载时不清（切标签要保留）。
  useEffect(() => {
    if (!enabled) return;
    if (!core.history.isDirty()) {
      clearOfficeDraft(path);
      markFileTabDirty(path, false);
      return;
    }
    const evicted = putOfficeDraft(path, {
      kind: OFFICE_DOC_KIND.XLSX,
      session: true,
      baseHash: session.fileHash,
      changeSet: buildChangeSet(core.history.replayOps()),
      payload: historyState,
    });
    for (const other of evicted) markFileTabDirty(other, false);
    markFileTabDirty(path, true);
  }, [core, enabled, historyState, path, session]);

  const track = useCallback(
    <T>(pending: Promise<T>): Promise<T> =>
      pending.then(
        (value) => {
          setEditError("");
          return value;
        },
        (error: unknown) => {
          fail(error);
          throw error;
        },
      ),
    [fail],
  );

  /** 草稿写盘；baseHash=null 不核指纹。没有改动不写，返回 null。 */
  const writeDraft = useCallback(
    (baseHash: string | null) =>
      core.history.save(async (ops: XlsxOfficeOp[]) =>
        ops.length === 0
          ? null
          : saveXlsxByPath({ path, changeSet: buildChangeSet(ops), baseHash }),
      ),
    [core, path],
  );

  /** 宿主说底稿之后磁盘被改过：问 取消 / 载入新版本 / 仍然保存。返回写盘结果，没写返回 null。 */
  const resolveBaseChanged = useCallback(async () => {
    const choice = await askXlsxSaveConflict(path);
    // 这次磁盘变化已经问过，磁盘同步稍后更新标签时不再当成新的外部改动
    await ackDisk();
    if (choice === OFFICE_SAVE_CONFLICT_CHOICE.OVERWRITE) return writeDraft(null);
    if (choice === OFFICE_SAVE_CONFLICT_CHOICE.RELOAD) await reloadFromDisk();
    return null;
  }, [ackDisk, path, reloadFromDisk, writeDraft]);

  const save = useCallback(async () => {
    if (saving) return;
    // 正在编辑的格子先失焦提交，再保存；焦点保存前后各还一次
    const focus = captureOfficeFocus();
    await flushOfficeEditing();
    restoreOfficeFocus(focus);
    setSaving(true);
    setSaveError("");
    try {
      const written = await writeDraft(session.fileHash).catch((error: unknown) => {
        if (!isErrorCode(error, ERROR_CODE.OFFICE_XLSX_BASE_CHANGED)) throw error;
        return resolveBaseChanged();
      });
      if (written) {
        // 自己写的盘不算外部改动
        ack(written);
        // 原地换底稿（reopen 不带参数）：会话拿到新文件的指纹，下次保存才对得上；草稿已清空，onReopen 时不重放
        await session.reopen().catch(fail);
      }
    } catch (error) {
      setSaveError(describeOfficeSaveError(error));
    } finally {
      setSaving(false);
      restoreOfficeFocus(focus);
    }
  }, [ack, fail, resolveBaseChanged, saving, session, writeDraft]);

  const editing = useMemo<XlsxEditing>(
    () => ({
      runOps: (ops: XlsxOfficeOp[]): Promise<XlsxEditResult> => track(core.history.apply(ops)),
      clearRanges: (sheetId: string, ranges: XlsxRange[]) => {
        const run = session
          .layout(sheetId)
          .then((layout) => clearRangesOps(sheetId, ranges, layout))
          .then((ops) => (ops.length > 0 ? core.history.apply(ops) : null));
        void track(run).catch(() => undefined);
      },
      cut: (api: XlsxGridApi) => void cutSelection(session, api),
      reportError: fail,
      undo: () => void track(core.history.undo()).catch(() => undefined),
      redo: () => void track(core.history.redo()).catch(() => undefined),
      save,
      draft: core.draft,
    }),
    [core, fail, save, session, track],
  );

  return {
    editing,
    // historyState 变了才会重渲染到这里，所以直接问 history
    dirty: core.history.isDirty(),
    saving,
    saveError,
    editError,
  };
}
