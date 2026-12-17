/**
 * Canvas Excel 按路径保存（批 2，设计 11.2）：不传 dataUrl、带 base_hash、写完只 stat；
 * 会话草稿走同一条路；底稿变了原样抛错，文案同「文件已被改动，没有保存」。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, tEditor } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { XLSX_APPLY_ACTION, XLSX_MANUAL_THREAD_ID } from "../office-xlsx/constants";
import { OFFICE_DOC_KIND } from "./constants";
import {
  clearAllOfficeDrafts,
  getOfficeDraft,
  getOfficeSessionDraft,
  hasOfficeDraft,
  putOfficeDraft,
} from "./officeDraftStore";
import { describeOfficeSaveError, saveOfficeDraft, saveXlsxByPath } from "./officeSaveService";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

const XLSX = "C:/w/book.xlsx";
const BASE_HASH = "ab".repeat(32);
const CHANGE_SET = {
  doc_kind: "xlsx",
  ops: [{ kind: "xlsx_set_range_values", sheet_id: "1", range: "A1", values: [["1"]] }],
} as const;

function tabFor(path: string): FileEditorTab {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === path);
  if (!tab || !isFileTab(tab)) throw new Error(`no tab ${path}`);
  return tab;
}

function expectedRequest() {
  return {
    request: {
      path: XLSX,
      data_url: null,
      change_set: CHANGE_SET,
      thread_id: XLSX_MANUAL_THREAD_ID,
      action_name: XLSX_APPLY_ACTION,
      base_hash: BASE_HASH,
    },
  };
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_STAT) return { size: 9, modified_ms: 2000 };
    return { success: true };
  });
  clearAllOfficeDrafts();
  useEditorStore.setState({
    tabs: [{ ...newFileTab(XLSX), fileKind: "office", dirty: true }],
    activeKey: XLSX,
  });
});

describe("saveXlsxByPath", () => {
  it("不传 dataUrl、带 base_hash，写完只 stat 并清掉未保存", async () => {
    const onWritten = vi.fn();
    const result = await saveXlsxByPath(
      { path: XLSX, changeSet: CHANGE_SET as never, baseHash: BASE_HASH },
      onWritten,
    );

    expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_SAVE_XLSX, expectedRequest());
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_READ_AS_DATA_URL, expect.anything());
    expect(result).toEqual({ byteSize: 9, modifiedMs: 2000 });
    expect(onWritten).toHaveBeenCalledWith(result);
    expect(tabFor(XLSX)).toMatchObject({
      dirty: false,
      saving: false,
      byteSize: 9,
      modifiedMs: 2000,
    });
  });

  it("底稿变了：原样抛错、不清草稿、标签仍未保存", async () => {
    putOfficeDraft(XLSX, {
      kind: OFFICE_DOC_KIND.XLSX,
      session: true,
      baseHash: BASE_HASH,
      changeSet: CHANGE_SET as never,
      payload: null,
    });
    const err = new CommandError({
      code: ERROR_CODE.OFFICE_XLSX_BASE_CHANGED,
      message: "x",
      retryable: false,
    });
    invokeCmd.mockRejectedValueOnce(err);

    await expect(saveOfficeDraft(XLSX)).rejects.toBe(err);
    expect(hasOfficeDraft(XLSX)).toBe(true);
    expect(tabFor(XLSX)).toMatchObject({ dirty: true, saving: false });
    expect(describeOfficeSaveError(err)).toBe(tEditor("office.saveConflict.notSaved"));
  });
});

describe("会话草稿", () => {
  it("关闭确认框按会话草稿保存，走按路径保存", async () => {
    putOfficeDraft(XLSX, {
      kind: OFFICE_DOC_KIND.XLSX,
      session: true,
      baseHash: BASE_HASH,
      changeSet: CHANGE_SET as never,
      payload: { log: [] },
    });

    await saveOfficeDraft(XLSX);

    expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_SAVE_XLSX, expectedRequest());
    expect(hasOfficeDraft(XLSX)).toBe(false);
  });

  it("新旧两种草稿互不误取", () => {
    putOfficeDraft(XLSX, {
      kind: OFFICE_DOC_KIND.XLSX,
      session: true,
      baseHash: BASE_HASH,
      changeSet: CHANGE_SET as never,
      payload: 1,
    });
    expect(getOfficeDraft(XLSX, OFFICE_DOC_KIND.XLSX)).toBeNull();
    expect(getOfficeSessionDraft<number>(XLSX, OFFICE_DOC_KIND.XLSX)?.payload).toBe(1);
    expect(getOfficeSessionDraft(XLSX, OFFICE_DOC_KIND.PPTX)).toBeNull();
  });
});
