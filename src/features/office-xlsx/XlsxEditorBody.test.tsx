/**
 * XLSX 入口选新旧编辑器（设计附录 A.6，批 1 块③）：开关关着时先开 Canvas 会话探测格数。
 * 覆盖正式版用户每次打开 xlsx 都会走的几条路：探测失败回旧编辑器、≤ 4 万格关会话回旧编辑器、
 * > 4 万格进只读并能切回旧编辑器（切回时关会话）。
 * 这些是还留在树里的旧路径：把 XLSX_LEGACY_EDITOR_ENABLED 打开来测，0.4.7 删旧编辑器时连本文件一起处理。
 * 常量为 false 的正式行为见 XlsxEditorBody.legacyOff.test.tsx。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { STORAGE_KEY } from "../../platform/storage";
import { XLSX_CANVAS_READONLY_MIN_CELLS } from "./constants";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import { XlsxEditorBody } from "./XlsxEditorBody";
import { setXlsxCanvasEnabled } from "./xlsxCanvasDevSwitch";
import { clearXlsxLegacyTab } from "./xlsxLegacyTabs";

const openXlsxSessionHandle = vi.hoisted(() => vi.fn());
const useOfficeEditSession = vi.hoisted(() => vi.fn());

vi.mock("./constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./constants")>()),
  XLSX_LEGACY_EDITOR_ENABLED: true,
}));
vi.mock("../open-with/openWith", () => ({ revealPath: vi.fn(async () => undefined) }));
vi.mock("./data/xlsxSessionHandle", () => ({ openXlsxSessionHandle }));
vi.mock("../office-save/useOfficeEditSession", () => ({ useOfficeEditSession }));
vi.mock("./ui/XlsxCanvasGrid", () => ({
  XlsxCanvasGrid: () => <div data-testid="canvas-grid" />,
}));
vi.mock("./polish/useXlsxPolishGridProps", () => ({ useXlsxPolishGridProps: () => ({}) }));
vi.mock("../../components/editor/office/OfficeOpenExternalButton", () => ({
  OfficeOpenExternalButton: () => null,
}));

const PATH = "C:/w/book.xlsx";
const SHEETS = [
  { sheetId: "s1", name: "Sheet1", visibility: "visible" },
  { sheetId: "s2", name: "Sheet2", visibility: "visible" },
];
const NOTICE = "表格较大，已用只读视图打开，不能编辑";
const SWITCH = "切回旧编辑器";

type FakeHandle = XlsxSessionHandle & {
  layout: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

/** 入口用例不关心的异步方法：永远不结束（不抛错，免得变成未处理的 rejection）。 */
const pending = (): Promise<never> => new Promise<never>(() => undefined);

function fakeHandle(cellsPerSheet: number): FakeHandle {
  // 句柄的方法逐个给桩；satisfies 让句柄接口以后再加方法时 tsc 直接报这里（大表只读视图会挂上真 hook）
  const methods = {
    query: vi.fn(pending),
    reopen: vi.fn(pending),
    refreshSheets: vi.fn(pending),
    invalidateLayouts: () => undefined,
    onReopen: () => () => undefined,
    onLayoutInvalidate: () => () => undefined,
    onSheetsChange: () => () => undefined,
    close: vi.fn(async () => undefined),
  } satisfies Omit<
    XlsxSessionHandle,
    "sessionId" | "path" | "fileHash" | "rev" | "open" | "blockCache" | "styleOf" | "layout"
  >;
  return {
    ...methods,
    open: { sheets: SHEETS },
    layout: vi.fn(async (sheetId: string) => ({ sheetId, rowCount: cellsPerSheet, colCount: 1 })),
  } as unknown as FakeHandle;
}

async function renderBody(): Promise<void> {
  await act(async () => {
    render(<XlsxEditorBody path={PATH} dataUrl={null} />);
  });
  // 等探测（open → 逐表 layout）和随后的 effect 都跑完
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function legacyRendered(): boolean {
  return useOfficeEditSession.mock.calls.some(([options]) => options?.path === PATH);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

// 「已切回旧编辑器」按标签记在模块里，用例之间清掉；Canvas 开关也还原到默认
afterEach(() => {
  clearXlsxLegacyTab(PATH);
  localStorage.removeItem(STORAGE_KEY.XLSX_CANVAS);
});

beforeEach(() => {
  // 这一组测的是开关关着时的大表入口，不跟默认值走
  setXlsxCanvasEnabled(false);
  openXlsxSessionHandle.mockReset();
  useOfficeEditSession.mockReset();
  useOfficeEditSession.mockReturnValue({
    model: null,
    setModel: vi.fn(),
    error: null,
    pendingCount: 0,
    containerProps: {},
    dirty: false,
    saving: false,
    saveError: null,
    save: vi.fn(),
  });
});

describe("XlsxEditorBody 大表入口", () => {
  it("会话打开失败：回旧编辑器，不显示只读提示", async () => {
    openXlsxSessionHandle.mockRejectedValue(new Error("worker down"));
    await renderBody();
    expect(legacyRendered()).toBe(true);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("取 layout 失败：关会话并回旧编辑器", async () => {
    const handle = fakeHandle(1);
    handle.layout.mockRejectedValue(new Error("layout failed"));
    openXlsxSessionHandle.mockResolvedValue(handle);
    await renderBody();
    expect(legacyRendered()).toBe(true);
    expect(handle.close).toHaveBeenCalledTimes(1);
  });

  it("不超过 4 万格：关会话并回旧编辑器", async () => {
    // 两张表加起来正好等于阈值，不算超过
    const handle = fakeHandle(XLSX_CANVAS_READONLY_MIN_CELLS / SHEETS.length);
    openXlsxSessionHandle.mockResolvedValue(handle);
    await renderBody();
    expect(legacyRendered()).toBe(true);
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("canvas-grid")).toBeNull();
  });

  it("超过 4 万格：Canvas 只读，会话不关；点切回旧编辑器后关会话", async () => {
    const handle = fakeHandle(XLSX_CANVAS_READONLY_MIN_CELLS + 1);
    openXlsxSessionHandle.mockResolvedValue(handle);
    await renderBody();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getByTestId("canvas-grid")).toBeTruthy();
    expect(legacyRendered()).toBe(false);
    expect(handle.close).not.toHaveBeenCalled();
    // 第一张表已超过阈值，不再取后面的表
    expect(handle.layout).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: SWITCH }));
    });
    expect(legacyRendered()).toBe(true);
    expect(handle.close).toHaveBeenCalledTimes(1);
  });
});
