/**
 * Office 人工保存服务的补充用例（45-3）：XLSX 走既有命令、错误码文案、脏路径筛选、
 * 多文件保存部分失败、并发确认与「不保存」清标记。
 */
import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, tEditor } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { XLSX_APPLY_ACTION, XLSX_MANUAL_THREAD_ID } from "../office-xlsx/constants";
import { OFFICE_DOC_KIND } from "./constants";
import { clearAllOfficeDrafts, hasOfficeDraft, putOfficeDraft } from "./officeDraftStore";
import {
  describeOfficeSaveError,
  dirtyOfficePaths,
  discardOfficeDraft,
  saveOfficeDocument,
} from "./officeSaveService";
import {
  OFFICE_UNSAVED_CHOICE,
  confirmOfficeUnsaved,
  useOfficeUnsavedGuardStore,
} from "./officeUnsavedGuard";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

const PPTX = "C:/w/deck.pptx";
const DOCX = "C:/w/report.docx";
const XLSX = "C:/w/book.xlsx";
const TEXT = "C:/w/notes.md";
const OLD_DATA_URL = "data:old";
const NEW_DATA_URL = "data:application/octet-stream;base64,TkVX";
const NEW_SIZE = 7;
const NEW_MTIME = 1800;

const CHANGE_SET = {
  doc_kind: "pptx",
  ops: [{ kind: "pptx_replace_text", slide_index: 0, shape_id: "2", text: "hi" }],
} as const;

function officeTab(path: string, dirty: boolean): FileEditorTab {
  return { ...newFileTab(path), fileKind: "office", dirty, dataUrl: OLD_DATA_URL };
}

function textTab(path: string): FileEditorTab {
  return { ...newFileTab(path), dirty: true };
}

function tabFor(path: string): FileEditorTab {
  const tab = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === path);
  if (!tab || !isFileTab(tab)) throw new Error(`no tab ${path}`);
  return tab;
}

function putDraft(path: string): void {
  putOfficeDraft(path, {
    kind: OFFICE_DOC_KIND.PPTX,
    original: {},
    model: {},
    dataUrl: OLD_DATA_URL,
    changeSet: CHANGE_SET as never,
  });
}

function ioError(): CommandError {
  return new CommandError({ code: ERROR_CODE.OFFICE_IO_FAILED, message: "x", retryable: false });
}

/** 保存命令按路径决定成败；读回命令总是成功。 */
function mockSave(failPaths: readonly string[] = []): void {
  invokeCmd.mockImplementation(async (cmd: string, args: { request?: { path: string } }) => {
    if (cmd === CMD.FS_READ_AS_DATA_URL) return NEW_DATA_URL;
    if (cmd === CMD.FS_STAT) return { size: NEW_SIZE, modified_ms: NEW_MTIME };
    if (args.request && failPaths.includes(args.request.path)) throw ioError();
    return { success: true };
  });
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  clearAllOfficeDrafts();
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  useEditorStore.setState({
    tabs: [officeTab(PPTX, true), officeTab(DOCX, true), officeTab(XLSX, false), textTab(TEXT)],
    activeKey: PPTX,
  });
});

describe("saveOfficeDocument：XLSX", () => {
  it("沿用 office_save_xlsx，作用域 office-manual，读回后刷新标签", async () => {
    mockSave();
    const onWritten = vi.fn();
    const result = await saveOfficeDocument(
      {
        path: XLSX,
        kind: OFFICE_DOC_KIND.XLSX,
        dataUrl: OLD_DATA_URL,
        changeSet: CHANGE_SET as never,
      },
      onWritten,
    );
    expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_SAVE_XLSX, {
      request: {
        path: XLSX,
        data_url: OLD_DATA_URL,
        change_set: CHANGE_SET,
        thread_id: XLSX_MANUAL_THREAD_ID,
        action_name: XLSX_APPLY_ACTION,
      },
    });
    expect(result).toEqual({ dataUrl: NEW_DATA_URL, byteSize: NEW_SIZE, modifiedMs: NEW_MTIME });
    expect(onWritten).toHaveBeenCalledWith(result);
    expect(tabFor(XLSX)).toMatchObject({ dirty: false, saving: false, dataUrl: NEW_DATA_URL });
  });

  it("FS_STAT 没有 modified_ms 时 modifiedMs 为 null", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_READ_AS_DATA_URL) return NEW_DATA_URL;
      if (cmd === CMD.FS_STAT) return { size: NEW_SIZE };
      return { success: true };
    });
    const result = await saveOfficeDocument({
      path: DOCX,
      kind: OFFICE_DOC_KIND.DOCX,
      dataUrl: OLD_DATA_URL,
      changeSet: CHANGE_SET as never,
    });
    expect(result.modifiedMs).toBeNull();
  });
});

describe("describeOfficeSaveError", () => {
  it("非法改动与 worker 请求失败给专门文案", () => {
    const invalid = new CommandError({
      code: ERROR_CODE.OFFICE_INVALID_PAYLOAD,
      message: "bad op",
      retryable: false,
    });
    expect(describeOfficeSaveError(invalid)).toBe(tEditor("office.save.errorInvalid"));
    const failed = new CommandError({
      code: ERROR_CODE.OFFICE_WORKER_REQUEST_FAILED,
      message: "crash",
      retryable: false,
    });
    expect(describeOfficeSaveError(failed)).toBe(tEditor("office.save.errorWorker"));
  });

  it("非 Error 的未知错误也转成字符串", () => {
    expect(describeOfficeSaveError("plain")).toBe("plain");
  });
});

describe("dirtyOfficePaths / discardOfficeDraft", () => {
  it("只列出未保存的 Office 标签，可按路径范围筛选", () => {
    expect(dirtyOfficePaths()).toEqual([PPTX, DOCX]);
    expect(dirtyOfficePaths([DOCX, XLSX, TEXT])).toEqual([DOCX]);
    expect(dirtyOfficePaths([])).toEqual([]);
  });

  it("不保存：清草稿与未保存标记", () => {
    putDraft(PPTX);
    discardOfficeDraft(PPTX);
    expect(hasOfficeDraft(PPTX)).toBe(false);
    expect(tabFor(PPTX).dirty).toBe(false);
    expect(dirtyOfficePaths()).toEqual([DOCX]);
  });
});

describe("关闭确认：多文件与并发", () => {
  it("第二个文件保存失败：第一个已保存，对话框只留失败及之后的文件", async () => {
    mockSave([DOCX]);
    putDraft(PPTX);
    putDraft(DOCX);
    const choice = confirmOfficeUnsaved();
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([PPTX, DOCX]);

    await act(() => useOfficeUnsavedGuardStore.getState().save());
    const state = useOfficeUnsavedGuardStore.getState();
    expect(state.pending?.paths).toEqual([DOCX]);
    expect(state.saving).toBe(false);
    expect(state.error).toBe(tEditor("office.save.errorIo"));
    expect(tabFor(PPTX).dirty).toBe(false);
    expect(tabFor(DOCX).dirty).toBe(true);
    expect(hasOfficeDraft(DOCX)).toBe(true);

    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await expect(choice).resolves.toBe(OFFICE_UNSAVED_CHOICE.DISCARDED);
    expect(tabFor(DOCX).dirty).toBe(false);
  });

  it("已有确认框在等待时，新的确认请求直接视为取消", async () => {
    const first = confirmOfficeUnsaved([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    await expect(confirmOfficeUnsaved([DOCX])).resolves.toBe(OFFICE_UNSAVED_CHOICE.CANCELLED);
    expect(useOfficeUnsavedGuardStore.getState().pending?.paths).toEqual([PPTX]);
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await expect(first).resolves.toBe(OFFICE_UNSAVED_CHOICE.CANCELLED);
  });

  it("保存进行中时「取消」「不保存」不生效", async () => {
    let release: () => void = () => undefined;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_READ_AS_DATA_URL) return NEW_DATA_URL;
      if (cmd === CMD.FS_STAT) return { size: NEW_SIZE, modified_ms: NEW_MTIME };
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { success: true };
    });
    putDraft(PPTX);
    const choice = confirmOfficeUnsaved([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    const saving = useOfficeUnsavedGuardStore.getState().save();
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().saving).toBe(true));
    // 写盘命令要等写前核对（异步）结束才发出；发出之前 release 还没接上，提前放行会让保存永远挂起。
    await vi.waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_SAVE_PPTX, expect.anything()),
    );

    useOfficeUnsavedGuardStore.getState().cancel();
    useOfficeUnsavedGuardStore.getState().discard();
    expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull();
    expect(hasOfficeDraft(PPTX)).toBe(true);

    release();
    await act(() => saving);
    await expect(choice).resolves.toBe(OFFICE_UNSAVED_CHOICE.SAVED);
  });
});
