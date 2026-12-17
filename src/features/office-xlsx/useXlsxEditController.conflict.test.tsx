/**
 * Canvas 设默认 A 线：保存冲突（宿主报 BASE_CHANGED → 取消 / 载入新版本 / 仍然保存）和开着时的外部改动
 * （没草稿原地重开，有草稿先问；自己保存写的盘不算）。收发层换成桩，只测编辑控制器里的分支。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import { clearAllOfficeDrafts, hasOfficeDraft } from "../office-save/officeDraftStore";
import { OFFICE_SAVE_CONFLICT_CHOICE } from "../office-save/officeSaveConflict";
import type { XlsxOfficeOp } from "./data/editOps";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import type { XlsxGridApi } from "./ui/gridTypes";
import { useXlsxEditController } from "./useXlsxEditController";
import { XLSX_EXTERNAL_CHANGE_CHOICE, XLSX_EXTERNAL_CHANGE_KIND } from "./xlsxConflictPrompts";

const saveXlsxByPath = vi.hoisted(() => vi.fn());
const invokeCmd = vi.hoisted(() => vi.fn());
const askXlsxSaveConflict = vi.hoisted(() => vi.fn());
const askXlsxExternalChange = vi.hoisted(() => vi.fn());

vi.mock("../office-save/officeSaveService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../office-save/officeSaveService")>()),
  saveXlsxByPath,
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("./xlsxConflictPrompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./xlsxConflictPrompts")>()),
  askXlsxSaveConflict,
  askXlsxExternalChange,
}));
// 收发层桩：每批 op 回一个空回包
vi.mock("./data/xlsxSessionEdit", () => ({
  XlsxSessionEdit: class {
    run = vi.fn(async () => ({ rev: 1, inverse: [], patches: [], invalidBlocks: [] }));
    handleReopen = vi.fn(async () => undefined);
    dispose = vi.fn();
  },
}));

const PATH = "C:/w/book.xlsx";
const BASE_HASH = "hash-1";
const OP = {
  kind: "xlsx_set_cell_value",
  sheet_id: "1",
  cell: "A1",
  value: "mine",
} as XlsxOfficeOp;
const WRITTEN = { byteSize: 30, modifiedMs: 3 };

let disk = { size: 10, modified_ms: 1 };

function fakeSession(fileHash: string) {
  return {
    path: PATH,
    sessionId: "s-1",
    rev: 0,
    fileHash,
    blockCache: new Map(),
    open: { sessionId: "s-1", fileHash, sheets: [] },
    reopen: vi.fn(async () => ({})),
    onReopen: () => () => undefined,
    layout: vi.fn(),
  } as unknown as XlsxSessionHandle & { reopen: ReturnType<typeof vi.fn> };
}

function setTabStat(byteSize: number, modifiedMs: number): void {
  useEditorStore.setState((s) => ({
    tabs: s.tabs.map((tab) => ({ ...tab, byteSize, modifiedMs })),
  }));
}

function baseChanged(): CommandError {
  return new CommandError({
    code: ERROR_CODE.OFFICE_XLSX_BASE_CHANGED,
    message: "x",
    retryable: false,
  });
}

async function mount(fileHash = BASE_HASH) {
  const session = fakeSession(fileHash);
  // ref 和 session 都要跨渲染稳定（生产里是 useRef / 会话句柄）：变了 useMemo 会换一套新的编辑核心
  const gridApiRef = createRef<XlsxGridApi | null>();
  const view = renderHook(() => useXlsxEditController(PATH, session, gridApiRef, true));
  // 等 useXlsxDiskChange 自己 stat 拿到已知状态
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { session, view };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
  // 上一例设的回值不能带过来
  saveXlsxByPath.mockReset();
  askXlsxSaveConflict.mockReset();
  askXlsxExternalChange.mockReset();
  clearAllOfficeDrafts();
  disk = { size: 10, modified_ms: 1 };
  invokeCmd.mockImplementation(async (cmd: string) => (cmd === CMD.FS_STAT ? disk : undefined));
  useEditorStore.setState({ tabs: [{ ...newFileTab(PATH), byteSize: 10, modifiedMs: 1 }] });
});

describe("保存冲突（BASE_CHANGED）", () => {
  it("仍然保存：不核指纹再存一次，存完原地换底稿", async () => {
    const { session, view } = await mount();
    await act(() => view.result.current.editing.runOps([OP]));
    saveXlsxByPath.mockRejectedValueOnce(baseChanged()).mockResolvedValueOnce(WRITTEN);
    askXlsxSaveConflict.mockResolvedValue(OFFICE_SAVE_CONFLICT_CHOICE.OVERWRITE);
    await act(() => view.result.current.editing.save());
    expect(saveXlsxByPath.mock.calls.map(([input]) => input.baseHash)).toEqual([BASE_HASH, null]);
    expect(session.reopen).toHaveBeenCalledTimes(1);
    expect(view.result.current.dirty).toBe(false);
    expect(view.result.current.saveError).toBe("");
  });

  it("载入新版本：丢掉改动和草稿，原地重开", async () => {
    const { session, view } = await mount();
    await act(() => view.result.current.editing.runOps([OP]));
    expect(hasOfficeDraft(PATH)).toBe(true);
    saveXlsxByPath.mockRejectedValueOnce(baseChanged());
    askXlsxSaveConflict.mockResolvedValue(OFFICE_SAVE_CONFLICT_CHOICE.RELOAD);
    await act(() => view.result.current.editing.save());
    expect(saveXlsxByPath).toHaveBeenCalledTimes(1);
    expect(session.reopen).toHaveBeenCalledTimes(1);
    expect(view.result.current.dirty).toBe(false);
    expect(hasOfficeDraft(PATH)).toBe(false);
  });

  it("取消：改动留着、不报错、不重开", async () => {
    const { session, view } = await mount();
    await act(() => view.result.current.editing.runOps([OP]));
    saveXlsxByPath.mockRejectedValueOnce(baseChanged());
    askXlsxSaveConflict.mockResolvedValue(OFFICE_SAVE_CONFLICT_CHOICE.CANCEL);
    await act(() => view.result.current.editing.save());
    expect(session.reopen).not.toHaveBeenCalled();
    expect(view.result.current.dirty).toBe(true);
    expect(view.result.current.saveError).toBe("");
  });
});

describe("切走期间磁盘被别处改了（草稿底稿对不上）", () => {
  it("回来时先问；载入新版就丢掉草稿", async () => {
    const first = await mount();
    await act(() => first.view.result.current.editing.runOps([OP]));
    first.view.unmount();
    askXlsxExternalChange.mockResolvedValue(XLSX_EXTERNAL_CHANGE_CHOICE.LOAD_NEW);
    const second = await mount("hash-2");
    expect(askXlsxExternalChange).toHaveBeenCalledWith(PATH, XLSX_EXTERNAL_CHANGE_KIND.AWAY);
    await waitFor(() => expect(second.view.result.current.dirty).toBe(false));
    expect(hasOfficeDraft(PATH)).toBe(false);
  });

  it("底稿没变：不问，草稿照旧恢复", async () => {
    const first = await mount();
    await act(() => first.view.result.current.editing.runOps([OP]));
    first.view.unmount();
    const second = await mount();
    expect(askXlsxExternalChange).not.toHaveBeenCalled();
    expect(second.view.result.current.dirty).toBe(true);
  });
});

describe("开着时磁盘被别处改了", () => {
  it("没草稿：不问，直接原地重开", async () => {
    const { session } = await mount();
    act(() => setTabStat(20, 2));
    await waitFor(() => expect(session.reopen).toHaveBeenCalledTimes(1));
    expect(askXlsxExternalChange).not.toHaveBeenCalled();
  });

  it("有草稿：先问；保留我的就不重开，改动还在", async () => {
    const { session, view } = await mount();
    await act(() => view.result.current.editing.runOps([OP]));
    askXlsxExternalChange.mockResolvedValue(XLSX_EXTERNAL_CHANGE_CHOICE.KEEP_MINE);
    act(() => setTabStat(20, 2));
    await waitFor(() =>
      expect(askXlsxExternalChange).toHaveBeenCalledWith(PATH, XLSX_EXTERNAL_CHANGE_KIND.LIVE),
    );
    expect(session.reopen).not.toHaveBeenCalled();
    expect(view.result.current.dirty).toBe(true);
  });

  it("自己保存写的盘不算外部改动", async () => {
    const { session, view } = await mount();
    await act(() => view.result.current.editing.runOps([OP]));
    saveXlsxByPath.mockImplementation(async () => {
      setTabStat(WRITTEN.byteSize, WRITTEN.modifiedMs);
      return WRITTEN;
    });
    await act(() => view.result.current.editing.save());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(session.reopen).toHaveBeenCalledTimes(1);
    expect(askXlsxExternalChange).not.toHaveBeenCalled();
  });
});
