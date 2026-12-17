/**
 * Office 人工保存 / 草稿缓存 / 关闭确认（45-1）。
 */
import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { OFFICE_DOC_KIND, OFFICE_DRAFT_CACHE_MAX, OFFICE_MANUAL_SAVE_ACTION } from "./constants";
import {
  clearAllOfficeDrafts,
  hasOfficeDraft,
  peekOfficeDraft,
  putOfficeDraft,
} from "./officeDraftStore";
import { describeOfficeSaveError, saveOfficeDocument } from "./officeSaveService";
import {
  OFFICE_UNSAVED_CHOICE,
  closeEditorTabsGuarded,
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
const NEW_DATA_URL = "data:application/octet-stream;base64,TkVX";
const NEW_SIZE = 42;
const NEW_MTIME = 1700;

const CHANGE_SET = {
  doc_kind: "pptx",
  ops: [{ kind: "pptx_replace_text", slide_index: 0, shape_id: "2", text: "hi" }],
} as const;

function officeTab(path: string, dirty: boolean): FileEditorTab {
  return { ...newFileTab(path), fileKind: "office", dirty, dataUrl: "data:old" };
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
    dataUrl: "data:old",
    changeSet: CHANGE_SET as never,
  });
}

function mockSaveOk(): void {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_READ_AS_DATA_URL) return NEW_DATA_URL;
    if (cmd === CMD.FS_STAT) return { size: NEW_SIZE, modified_ms: NEW_MTIME };
    return { success: true, path: PPTX, byte_size: NEW_SIZE };
  });
}

beforeEach(async () => {
  await initI18n("zh-CN");
  invokeCmd.mockReset();
  clearAllOfficeDrafts();
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  useEditorStore.setState({
    tabs: [officeTab(PPTX, true), officeTab(DOCX, false)],
    activeKey: PPTX,
  });
});

describe("officeDraftStore", () => {
  it("超过上限时按最近使用丢最旧的草稿并返回被丢弃的路径", () => {
    const evictedAll: string[] = [];
    for (let i = 0; i <= OFFICE_DRAFT_CACHE_MAX; i++) {
      evictedAll.push(
        ...putOfficeDraft(`C:/w/${i}.pptx`, {
          kind: OFFICE_DOC_KIND.PPTX,
          original: i,
          model: i,
          dataUrl: "d",
          changeSet: CHANGE_SET as never,
        }),
      );
    }
    expect(evictedAll).toEqual(["C:/w/0.pptx"]);
    expect(hasOfficeDraft("C:/w/0.pptx")).toBe(false);
    expect(hasOfficeDraft(`C:/w/${OFFICE_DRAFT_CACHE_MAX}.pptx`)).toBe(true);
  });

  it("关闭标签时清掉该文件的草稿", () => {
    putDraft(PPTX);
    useEditorStore.getState().closeTab(PPTX);
    expect(hasOfficeDraft(PPTX)).toBe(false);
  });
});

describe("saveOfficeDocument", () => {
  it("PPTX 走 office_save_pptx（不带 thread_id），成功后刷新标签并清草稿", async () => {
    mockSaveOk();
    putDraft(PPTX);
    await saveOfficeDocument({
      path: PPTX,
      kind: OFFICE_DOC_KIND.PPTX,
      dataUrl: "data:old",
      changeSet: CHANGE_SET as never,
    });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.OFFICE_SAVE_PPTX, {
      request: {
        path: PPTX,
        data_url: "data:old",
        change_set: CHANGE_SET,
        thread_id: null,
        action_name: OFFICE_MANUAL_SAVE_ACTION,
      },
    });
    const tab = tabFor(PPTX);
    expect(tab).toMatchObject({
      dirty: false,
      saving: false,
      dataUrl: NEW_DATA_URL,
      byteSize: NEW_SIZE,
      modifiedMs: NEW_MTIME,
    });
    expect(hasOfficeDraft(PPTX)).toBe(false);
  });

  it("DOCX 走 office_save_docx", async () => {
    mockSaveOk();
    await saveOfficeDocument({
      path: DOCX,
      kind: OFFICE_DOC_KIND.DOCX,
      dataUrl: "data:old",
      changeSet: CHANGE_SET as never,
    });
    expect(invokeCmd.mock.calls[0][0]).toBe(CMD.OFFICE_SAVE_DOCX);
  });

  it("保存失败：标签保持未保存、草稿保留，错误码映射成可读文案", async () => {
    const err = new CommandError({
      code: ERROR_CODE.OFFICE_IO_FAILED,
      message: "locked",
      retryable: false,
    });
    invokeCmd.mockRejectedValue(err);
    putDraft(PPTX);
    await expect(
      saveOfficeDocument({
        path: PPTX,
        kind: OFFICE_DOC_KIND.PPTX,
        dataUrl: "data:old",
        changeSet: CHANGE_SET as never,
      }),
    ).rejects.toBe(err);
    expect(tabFor(PPTX)).toMatchObject({ dirty: true, saving: false, dataUrl: "data:old" });
    expect(hasOfficeDraft(PPTX)).toBe(true);
    expect(describeOfficeSaveError(err)).toContain("无法写入文件");
    const worker = new CommandError({
      code: ERROR_CODE.OFFICE_WORKER_UNAVAILABLE,
      message: "x",
      retryable: true,
    });
    expect(describeOfficeSaveError(worker)).toContain("Office 处理组件");
    expect(describeOfficeSaveError(new Error("boom"))).toBe("boom");
  });
});

describe("关闭确认", () => {
  it("没有未保存修改时直接放行，不弹框", async () => {
    await expect(confirmOfficeUnsaved([DOCX])).resolves.toBe(OFFICE_UNSAVED_CHOICE.SAVED);
    expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull();
  });

  it("取消：标签不关、仍是未保存", async () => {
    putDraft(PPTX);
    const closing = closeEditorTabsGuarded([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
    await closing;
    expect(tabFor(PPTX).dirty).toBe(true);
    expect(hasOfficeDraft(PPTX)).toBe(true);
  });

  it("不保存：丢草稿后关闭，不调保存命令", async () => {
    putDraft(PPTX);
    const closing = closeEditorTabsGuarded([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    act(() => useOfficeUnsavedGuardStore.getState().discard());
    await closing;
    expect(useEditorStore.getState().tabs.some((t) => t.id === PPTX)).toBe(false);
    expect(hasOfficeDraft(PPTX)).toBe(false);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("保存：按草稿保存成功后关闭", async () => {
    mockSaveOk();
    putDraft(PPTX);
    const closing = closeEditorTabsGuarded([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    await act(() => useOfficeUnsavedGuardStore.getState().save());
    await closing;
    expect(invokeCmd.mock.calls[0][0]).toBe(CMD.OFFICE_SAVE_PPTX);
    expect(useEditorStore.getState().tabs.some((t) => t.id === PPTX)).toBe(false);
  });

  it("保存失败：对话框保留并显示原因，标签不关", async () => {
    invokeCmd.mockRejectedValue(
      new CommandError({ code: ERROR_CODE.OFFICE_IO_FAILED, message: "x", retryable: false }),
    );
    putDraft(PPTX);
    void closeEditorTabsGuarded([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    await act(() => useOfficeUnsavedGuardStore.getState().save());
    const state = useOfficeUnsavedGuardStore.getState();
    expect(state.pending?.paths).toEqual([PPTX]);
    expect(state.error).toContain("无法写入文件");
    expect(useEditorStore.getState().tabs.some((t) => t.id === PPTX)).toBe(true);
    act(() => useOfficeUnsavedGuardStore.getState().cancel());
  });

  it("草稿已丢（缓存挤出）时不保存也不报错，按已保存放行", async () => {
    putDraft(PPTX);
    const pending = peekOfficeDraft(PPTX);
    expect(pending).not.toBeNull();
    clearAllOfficeDrafts();
    const closing = closeEditorTabsGuarded([PPTX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    await act(() => useOfficeUnsavedGuardStore.getState().save());
    await closing;
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
