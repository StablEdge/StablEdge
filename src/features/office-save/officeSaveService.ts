/**
 * Office 人工保存服务：把编辑器本地的 ChangeSet 交给宿主写回原文件，再重读磁盘刷新标签。
 *
 * - PPTX / DOCX 走 `office_save_pptx` / `office_save_docx`：宿主忽略 thread_id，不进 edit_cache，
 *   在 `office-manual` 作用域记一份 `manual_save` 版本。
 * - XLSX 沿用既有 `office_save_xlsx`（`office-manual` / `apply_changes`）；Canvas Excel 走 `saveXlsxByPath`
 *   （不传 dataUrl、带 base_hash，写完只 stat）。
 *
 * 编辑器（已挂载）和关闭确认框（标签可能已卸载，只剩草稿）共用 `saveOfficeDocument`。
 * 写盘前先核对磁盘有没有被别处改过（见 `officeSaveConflict`）。
 */
import type { OfficeChangeSet } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd, isErrorCode } from "../../platform/invoke";
import { describeFileTooLarge } from "../../shared/format/fsErrorMessage";
import { tEditor } from "../../i18n/t";
import { markFileTabDirty } from "../../stores/editorFileDirty";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { XLSX_APPLY_ACTION, XLSX_MANUAL_THREAD_ID } from "../office-xlsx/constants";
import { OFFICE_DOC_KIND, OFFICE_MANUAL_SAVE_ACTION, type OfficeDocKind } from "./constants";
import { clearOfficeDraft, peekOfficeDraft } from "./officeDraftStore";
import {
  OFFICE_SAVE_CONFLICT_REASON,
  guardOfficeOverwrite,
  isOfficeSaveConflict,
} from "./officeSaveConflict";

export interface OfficeSaveInput {
  path: string;
  kind: OfficeDocKind;
  /** 生成 ChangeSet 基线的 data URL。 */
  dataUrl: string;
  changeSet: OfficeChangeSet;
}

export interface OfficeSaveResult {
  dataUrl: string;
  byteSize: number;
  modifiedMs: number | null;
}

function patchFileTab(path: string, patch: Partial<FileEditorTab>): void {
  useEditorStore.setState((state) => ({
    tabs: state.tabs.map((tab) =>
      isFileTab(tab) && tab.path === path ? { ...tab, ...patch } : tab,
    ),
  }));
}

async function invokeSave(input: OfficeSaveInput): Promise<void> {
  const base = { path: input.path, data_url: input.dataUrl, change_set: input.changeSet };
  switch (input.kind) {
    case OFFICE_DOC_KIND.PPTX:
      await invokeCmd(CMD.OFFICE_SAVE_PPTX, {
        request: { ...base, thread_id: null, action_name: OFFICE_MANUAL_SAVE_ACTION },
      });
      return;
    case OFFICE_DOC_KIND.DOCX:
      await invokeCmd(CMD.OFFICE_SAVE_DOCX, {
        request: { ...base, thread_id: null, action_name: OFFICE_MANUAL_SAVE_ACTION },
      });
      return;
    case OFFICE_DOC_KIND.XLSX:
      await invokeCmd(CMD.OFFICE_SAVE_XLSX, {
        request: { ...base, thread_id: XLSX_MANUAL_THREAD_ID, action_name: XLSX_APPLY_ACTION },
      });
      return;
  }
}

/**
 * 保存一份文档并把标签刷新为磁盘新内容（dataUrl / byteSize / modifiedMs，dirty=false）。
 *
 * 同步 modifiedMs：否则自动重载会认为文件被外部改过，再整份重读一遍。
 * 失败时抛出原始错误（由 `describeOfficeSaveError` 转文案），标签保持未保存。
 * 磁盘在底稿之后被改过且用户没选「仍然保存」时抛 `OfficeSaveConflictError`，不写盘。
 */
export async function saveOfficeDocument(
  input: OfficeSaveInput,
  /** 读回磁盘后、更新标签前回调：已挂载的编辑器据此认出「这是自己刚写的」，不再重新解析。 */
  onWritten?: (result: OfficeSaveResult) => void,
): Promise<OfficeSaveResult> {
  await guardOfficeOverwrite(input.path);
  patchFileTab(input.path, { saving: true });
  try {
    await invokeSave(input);
    const [dataUrl, meta] = await Promise.all([
      invokeCmd(CMD.FS_READ_AS_DATA_URL, { path: input.path }),
      invokeCmd(CMD.FS_STAT, { path: input.path }),
    ]);
    const result = { dataUrl, byteSize: meta.size, modifiedMs: meta.modified_ms ?? null };
    clearOfficeDraft(input.path);
    onWritten?.(result);
    patchFileTab(input.path, { ...result, dirty: false });
    return result;
  } finally {
    patchFileTab(input.path, { saving: false });
  }
}

export interface XlsxPathSaveInput {
  path: string;
  changeSet: OfficeChangeSet;
  /**
   * 底稿的 SHA-256；磁盘已不是这份时宿主返回 OFFICE_XLSX_BASE_CHANGED，不写盘。
   * null = 不核对（保存冲突框里选了「仍然保存」：改动写进磁盘上的新版本）。
   */
  baseHash: string | null;
}

export type XlsxPathSaveResult = Omit<OfficeSaveResult, "dataUrl">;

/**
 * Canvas Excel 按路径保存（设计 11.2）：不传 dataUrl，宿主用 base_hash 挡住「底稿之后磁盘被改过」，
 * 所以不走 `guardOfficeOverwrite` 的修改时间弹窗；写完只 stat，不再整份重读。
 * 磁盘变了时原样抛 OFFICE_XLSX_BASE_CHANGED，由 Canvas 编辑控制器弹保存冲突框（xlsxConflictPrompts）。
 */
export async function saveXlsxByPath(
  input: XlsxPathSaveInput,
  onWritten?: (result: XlsxPathSaveResult) => void,
): Promise<XlsxPathSaveResult> {
  patchFileTab(input.path, { saving: true });
  try {
    await invokeCmd(CMD.OFFICE_SAVE_XLSX, {
      request: {
        path: input.path,
        data_url: null,
        change_set: input.changeSet,
        thread_id: XLSX_MANUAL_THREAD_ID,
        action_name: XLSX_APPLY_ACTION,
        base_hash: input.baseHash,
      },
    });
    const meta = await invokeCmd(CMD.FS_STAT, { path: input.path });
    const result = { byteSize: meta.size, modifiedMs: meta.modified_ms ?? null };
    clearOfficeDraft(input.path);
    onWritten?.(result);
    patchFileTab(input.path, { ...result, dirty: false });
    return result;
  } finally {
    patchFileTab(input.path, { saving: false });
  }
}

/** 按草稿缓存保存（标签已卸载时由关闭确认框调用）。没有草稿视为无需保存。 */
export async function saveOfficeDraft(path: string): Promise<void> {
  const draft = peekOfficeDraft(path);
  if (!draft) return;
  if (draft.session) {
    await saveXlsxByPath({ path, changeSet: draft.changeSet, baseHash: draft.baseHash });
    return;
  }
  await saveOfficeDocument({
    path,
    kind: draft.kind,
    dataUrl: draft.dataUrl,
    changeSet: draft.changeSet,
  });
}

/** 选「不保存」：丢草稿、清未保存标记，磁盘内容不变。 */
export function discardOfficeDraft(path: string): void {
  clearOfficeDraft(path);
  markFileTabDirty(path, false);
}

/** 当前有未保存修改的 Office 标签路径（关闭确认的输入）。 */
export function dirtyOfficePaths(paths?: readonly string[]): string[] {
  const scope = paths ? new Set(paths) : null;
  return useEditorStore
    .getState()
    .tabs.filter(
      (tab): tab is FileEditorTab =>
        isFileTab(tab) &&
        tab.fileKind === "office" &&
        tab.dirty &&
        (scope === null || scope.has(tab.path)),
    )
    .map((tab) => tab.path);
}

/** 保存失败 → 用户可读文案：按宿主错误码区分，未知错误带上原始信息。 */
export function describeOfficeSaveError(err: unknown): string {
  if (isOfficeSaveConflict(err, OFFICE_SAVE_CONFLICT_REASON.RELOADED)) return "";
  if (isOfficeSaveConflict(err) || isErrorCode(err, ERROR_CODE.OFFICE_XLSX_BASE_CHANGED)) {
    return tEditor("office.saveConflict.notSaved");
  }
  const tooLarge = describeFileTooLarge(err);
  if (tooLarge) return tooLarge;
  if (isErrorCode(err, ERROR_CODE.OFFICE_IO_FAILED)) return tEditor("office.save.errorIo");
  if (
    isErrorCode(err, ERROR_CODE.OFFICE_WORKER_UNAVAILABLE) ||
    isErrorCode(err, ERROR_CODE.OFFICE_WORKER_REQUEST_FAILED)
  ) {
    return tEditor("office.save.errorWorker");
  }
  if (isErrorCode(err, ERROR_CODE.OFFICE_INVALID_PAYLOAD)) {
    return tEditor("office.save.errorInvalid");
  }
  if (isErrorCode(err, ERROR_CODE.OFFICE_DOC_PROTECTED)) {
    return tEditor("office.save.errorProtected");
  }
  const detail = err instanceof Error ? err.message : String(err);
  return tEditor("office.save.errorUnknown", { detail });
}
