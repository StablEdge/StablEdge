/**
 * 保存前的磁盘冲突检查：磁盘没变（或只变了修改时间）照常保存；被别处改过时按用户选择覆盖 / 取消 / 载入新版本；
 * 关闭确认里选「载入新版本」的文件不再算未保存。
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, tEditor } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { clearXlsxLegacyTab, setXlsxLegacyTab } from "../office-xlsx/xlsxLegacyTabs";
import { OFFICE_DOC_KIND } from "./constants";
import { clearAllOfficeDrafts, hasOfficeDraft, putOfficeDraft } from "./officeDraftStore";
import {
  OFFICE_SAVE_CONFLICT_CHOICE,
  OFFICE_SAVE_CONFLICT_REASON,
  isOfficeSaveConflict,
  useOfficeSaveConflictStore,
  type OfficeSaveConflictChoice,
} from "./officeSaveConflict";
import { describeOfficeSaveError, saveOfficeDocument } from "./officeSaveService";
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

const XLSX = "C:/w/book.xlsx";
const BASE_URL = "data:base";
const DISK_URL = "data:application/octet-stream;base64,QUdFTlQ=";
const BASE_SIZE = 10;
const BASE_MTIME = 1000;
const AGENT_MTIME = 2000;
const CHANGE_SET = {
  doc_kind: "xlsx",
  ops: [{ kind: "xlsx_set_cell", sheet: "Sheet1", cell: "A1", value: "1" }],
} as const;

function officeTab(modifiedMs: number | null): FileEditorTab {
  return {
    ...newFileTab(XLSX),
    fileKind: "office",
    loading: false,
    dirty: true,
    dataUrl: BASE_URL,
    byteSize: BASE_SIZE,
    modifiedMs,
  };
}

function tab(): FileEditorTab {
  const found = useEditorStore.getState().tabs.find((t) => isFileTab(t) && t.path === XLSX);
  if (!found || !isFileTab(found)) throw new Error("no tab");
  return found;
}

/** 磁盘当前的 stat；保存命令之后磁盘变成写出的新状态。 */
function mockDisk(mtime: number): void {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.FS_STAT) return { size: BASE_SIZE, modified_ms: mtime };
    if (cmd === CMD.FS_READ_AS_DATA_URL) return DISK_URL;
    return { success: true };
  });
}

function save() {
  return saveOfficeDocument({
    path: XLSX,
    kind: OFFICE_DOC_KIND.XLSX,
    dataUrl: BASE_URL,
    changeSet: CHANGE_SET as never,
  });
}

function savedToDisk(): boolean {
  return invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.OFFICE_SAVE_XLSX);
}

async function answer(choice: OfficeSaveConflictChoice): Promise<void> {
  await vi.waitFor(() => expect(useOfficeSaveConflictStore.getState().pending).not.toBeNull());
  act(() => useOfficeSaveConflictStore.getState().choose(choice));
}

beforeEach(async () => {
  await initI18n("zh-CN");
  // 这里测的是旧编辑器（整份数据 URL）的保存冲突：Canvas 默认开时只有「已切回旧编辑器」的标签走这条路，
  // 所以把标签标成已切回，重读按数据 URL 走，不跟 Canvas 默认值变
  setXlsxLegacyTab(XLSX, "ready");
  invokeCmd.mockReset();
  clearAllOfficeDrafts();
  useOfficeSaveConflictStore.setState({ pending: null });
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
  useEditorStore.setState({ tabs: [officeTab(BASE_MTIME)], activeKey: XLSX });
});

afterEach(() => clearXlsxLegacyTab(XLSX));

describe("saveOfficeDocument：保存前核对磁盘", () => {
  it("磁盘没变：不弹窗，照常写盘", async () => {
    mockDisk(BASE_MTIME);
    await save();
    expect(savedToDisk()).toBe(true);
    expect(useOfficeSaveConflictStore.getState().pending).toBeNull();
  });

  it("修改时间变了但内容和标签记下的一样：不弹窗，照常写盘", async () => {
    useEditorStore.setState({ tabs: [{ ...officeTab(BASE_MTIME), dataUrl: DISK_URL }] });
    mockDisk(AGENT_MTIME);
    await save();
    expect(savedToDisk()).toBe(true);
    expect(useOfficeSaveConflictStore.getState().pending).toBeNull();
  });

  it("标签没有记下修改时间：无从比较，照常写盘", async () => {
    useEditorStore.setState({ tabs: [officeTab(null)] });
    mockDisk(AGENT_MTIME);
    await save();
    expect(savedToDisk()).toBe(true);
  });

  it("磁盘被改过、选仍然保存：写盘", async () => {
    mockDisk(AGENT_MTIME);
    const pending = save();
    await answer(OFFICE_SAVE_CONFLICT_CHOICE.OVERWRITE);
    await pending;
    expect(savedToDisk()).toBe(true);
  });

  it("磁盘被改过、选取消：不写盘，仍是未保存，给出原因", async () => {
    mockDisk(AGENT_MTIME);
    const pending = save();
    await answer(OFFICE_SAVE_CONFLICT_CHOICE.CANCEL);
    const err = await pending.catch((e: unknown) => e);
    expect(isOfficeSaveConflict(err, OFFICE_SAVE_CONFLICT_REASON.CANCELLED)).toBe(true);
    expect(describeOfficeSaveError(err)).toBe(tEditor("office.saveConflict.notSaved"));
    expect(savedToDisk()).toBe(false);
    expect(tab().dirty).toBe(true);
  });

  it("磁盘被改过、选载入新版本：不写盘，丢草稿并按磁盘重读", async () => {
    putOfficeDraft(XLSX, {
      kind: OFFICE_DOC_KIND.XLSX,
      original: {},
      model: {},
      dataUrl: BASE_URL,
      changeSet: CHANGE_SET as never,
    });
    mockDisk(AGENT_MTIME);
    const pending = save();
    await answer(OFFICE_SAVE_CONFLICT_CHOICE.RELOAD);
    const err = await pending.catch((e: unknown) => e);
    expect(isOfficeSaveConflict(err, OFFICE_SAVE_CONFLICT_REASON.RELOADED)).toBe(true);
    expect(describeOfficeSaveError(err)).toBe("");
    expect(savedToDisk()).toBe(false);
    expect(hasOfficeDraft(XLSX)).toBe(false);
    expect(tab()).toMatchObject({ dirty: false, dataUrl: DISK_URL, modifiedMs: AGENT_MTIME });
  });
});

describe("关闭确认里的保存遇到冲突", () => {
  function putDraft(): void {
    putOfficeDraft(XLSX, {
      kind: OFFICE_DOC_KIND.XLSX,
      original: {},
      model: {},
      dataUrl: BASE_URL,
      changeSet: CHANGE_SET as never,
    });
  }

  it("选载入新版本：视为已处理，关闭流程继续", async () => {
    putDraft();
    mockDisk(AGENT_MTIME);
    const choice = confirmOfficeUnsaved([XLSX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    const saving = useOfficeUnsavedGuardStore.getState().save();
    await answer(OFFICE_SAVE_CONFLICT_CHOICE.RELOAD);
    await saving;
    await expect(choice).resolves.toBe(OFFICE_UNSAVED_CHOICE.SAVED);
    expect(savedToDisk()).toBe(false);
  });

  it("选取消：确认框留着并显示原因", async () => {
    putDraft();
    mockDisk(AGENT_MTIME);
    void confirmOfficeUnsaved([XLSX]);
    await vi.waitFor(() => expect(useOfficeUnsavedGuardStore.getState().pending).not.toBeNull());
    const saving = useOfficeUnsavedGuardStore.getState().save();
    await answer(OFFICE_SAVE_CONFLICT_CHOICE.CANCEL);
    await saving;
    const state = useOfficeUnsavedGuardStore.getState();
    expect(state.pending?.paths).toEqual([XLSX]);
    expect(state.error).toBe(tEditor("office.saveConflict.notSaved"));
    expect(savedToDisk()).toBe(false);
  });
});
