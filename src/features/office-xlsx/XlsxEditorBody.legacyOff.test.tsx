/**
 * XLSX_LEGACY_EDITOR_ENABLED 为 false（0.4.6 正式行为，用户 11-24 定）：界面上没有任何回旧编辑器的入口；
 * 只有远端 SSH 工作区和「路径不在允许范围内」被拒（OFFICE_PATH_DENIED）两种情况静默改用旧编辑器，
 * 其余打不开的情况就地报错，给「用系统应用打开」「在文件夹中显示」。0.4.7 删旧编辑器时连兜底一起重看。
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { STORAGE_KEY } from "../../platform/storage";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import type { XlsxEditController } from "./useXlsxEditController";
import { XlsxEditorBody } from "./XlsxEditorBody";
import { clearXlsxLegacyTab, xlsxLegacyTabState } from "./xlsxLegacyTabs";

const openXlsxSessionHandle = vi.hoisted(() => vi.fn());
const useOfficeEditSession = vi.hoisted(() => vi.fn());
const revealPath = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>(async () => undefined));
const isRemoteWorkspacePath = vi.hoisted(() => vi.fn<(path: string) => boolean>(() => false));
const sheetViewProps = vi.hoisted(() => vi.fn());

vi.mock("./constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./constants")>()),
  XLSX_LEGACY_EDITOR_ENABLED: false,
}));
vi.mock("./data/xlsxSessionHandle", () => ({ openXlsxSessionHandle }));
vi.mock("../office-save/useOfficeEditSession", () => ({ useOfficeEditSession }));
vi.mock("../open-with/openWith", () => ({ revealPath }));
vi.mock("../../stores/remoteWorkspacePath", () => ({ isRemoteWorkspacePath }));
vi.mock("../office-save/OfficeSaveControls", () => ({
  OfficeSaveControls: () => <div data-testid="save-controls" />,
}));
vi.mock("../../components/editor/office/OfficeOpenExternalButton", () => ({
  OfficeOpenExternalButton: ({ label }: { label: string }) => (
    <button type="button">{label}</button>
  ),
}));
// 编辑栏只留尾部按钮区（保存、系统打开、切回旧编辑器都在这里）
vi.mock("./ui/XlsxFormulaBar", () => ({
  XlsxFormulaBar: ({ trailing }: { trailing: ReactNode }) => <div>{trailing}</div>,
}));
// 表格视图换成真编辑外壳 + 假网格：编辑控制器、工具层这些与入口无关的重活不挂
vi.mock("./XlsxCanvasSheetView", async () => {
  const { XlsxCanvasEditFrame } = await import("./ui/XlsxCanvasEditFrame");
  const controller = {
    editing: { save: async () => undefined },
    dirty: false,
    saving: false,
    saveError: null,
    editError: null,
  } as unknown as XlsxEditController;
  return {
    XlsxCanvasSheetView: (props: {
      session: XlsxSessionHandle;
      readOnly: boolean;
      onUseLegacy?: () => void;
    }) => {
      sheetViewProps(props);
      return (
        <XlsxCanvasEditFrame
          session={props.session}
          sheetId="s1"
          readOnly={props.readOnly}
          controller={controller}
          selection={null}
          gridApiRef={{ current: null }}
          onUseLegacy={props.onUseLegacy}
        >
          <div data-testid="canvas-grid" />
        </XlsxCanvasEditFrame>
      );
    },
  };
});

const PATH = "C:/w/book.xlsx";
const SWITCH = "切回旧编辑器";
const NOTICE = "表格较大，已用只读视图打开，不能编辑";
const PARSE_FAILED = "XLSX 解析失败";
const OPEN_SYSTEM = "用系统应用打开";
const REVEAL = "在文件夹中显示";
/** 界面上任何「切回 / 旧编辑器」字样都不该出现。 */
const LEGACY_WORDING = /切回|旧编辑器/;

const initialEditorState = useEditorStore.getState();
const reloadFromDisk = vi.fn<(path: string) => Promise<void>>(async () => undefined);

function fakeHandle(): XlsxSessionHandle {
  return {
    path: PATH,
    open: { sheets: [{ sheetId: "s1", name: "Sheet1", visibility: "visible" }] },
    close: vi.fn(async () => undefined),
  } as unknown as XlsxSessionHandle;
}

function hostError(code: string): CommandError {
  return new CommandError({ code, message: "raw", retryable: false });
}

async function renderBody(): Promise<void> {
  await act(async () => {
    render(<XlsxEditorBody path={PATH} dataUrl={null} />);
  });
  // 等会话打开、静默兜底的重读和随后的 effect 都跑完
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function legacyRendered(): boolean {
  return useOfficeEditSession.mock.calls.some(([options]) => options?.path === PATH);
}

function lastSheetViewProps(): { readOnly: boolean; onUseLegacy?: () => void } {
  return sheetViewProps.mock.calls.at(-1)?.[0];
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  openXlsxSessionHandle.mockReset();
  sheetViewProps.mockReset();
  revealPath.mockClear();
  reloadFromDisk.mockClear();
  isRemoteWorkspacePath.mockReset();
  isRemoteWorkspacePath.mockReturnValue(false);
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
  // 按路径打开的标签没有 data URL：兜底必须先从磁盘重读，旧编辑器才拿得到内容
  useEditorStore.setState({
    tabs: [{ ...newFileTab(PATH), loading: false, deferred: null, dataUrl: null }],
    reloadFromDisk,
  });
});

afterEach(() => {
  cleanup();
  useEditorStore.setState(initialEditorState, true);
  clearXlsxLegacyTab(PATH);
  localStorage.removeItem(STORAGE_KEY.XLSX_CANVAS);
});

describe("XlsxEditorBody（不允许回旧编辑器）", () => {
  it("会话打开失败：就地报错，只给系统打开和在文件夹中显示，没有切回旧编辑器", async () => {
    openXlsxSessionHandle.mockRejectedValue(new Error("worker down"));
    await renderBody();
    expect(screen.getByText(new RegExp(PARSE_FAILED))).toBeTruthy();
    expect(screen.queryByRole("button", { name: SWITCH })).toBeNull();
    expect(screen.getByRole("button", { name: OPEN_SYSTEM })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: REVEAL }));
    expect(revealPath).toHaveBeenCalledWith(PATH);
    expect(legacyRendered()).toBe(false);
  });

  it("本机存了「关」也仍是可编辑 Canvas，没有大表只读提示", async () => {
    localStorage.setItem(STORAGE_KEY.XLSX_CANVAS, "0");
    openXlsxSessionHandle.mockResolvedValue(fakeHandle());
    await renderBody();
    expect(screen.getByTestId("canvas-grid")).toBeTruthy();
    expect(screen.getByTestId("save-controls")).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(lastSheetViewProps().readOnly).toBe(false);
    expect(legacyRendered()).toBe(false);
  });

  it("可编辑 Canvas 的编辑栏上没有切回旧编辑器", async () => {
    openXlsxSessionHandle.mockResolvedValue(fakeHandle());
    await renderBody();
    expect(screen.getByTestId("save-controls")).toBeTruthy();
    expect(screen.getByRole("button", { name: OPEN_SYSTEM })).toBeTruthy();
    expect(lastSheetViewProps().onUseLegacy).toBeUndefined();
    expect(screen.queryByRole("button", { name: SWITCH })).toBeNull();
    expect(screen.queryByText(LEGACY_WORDING)).toBeNull();
  });

  it("远端工作区的 xlsx：按通用远端判定直接静默进旧编辑器，不试 Canvas，不出现切换字样", async () => {
    isRemoteWorkspacePath.mockImplementation((path: string) => path === PATH);
    await renderBody();
    expect(isRemoteWorkspacePath).toHaveBeenCalled();
    expect(isRemoteWorkspacePath.mock.calls.every(([path]) => path === PATH)).toBe(true);
    expect(openXlsxSessionHandle).not.toHaveBeenCalled();
    expect(reloadFromDisk).toHaveBeenCalledWith(PATH);
    expect(xlsxLegacyTabState(PATH)).toBe("ready");
    expect(legacyRendered()).toBe(true);
    expect(screen.queryByText(LEGACY_WORDING)).toBeNull();
    expect(screen.queryByRole("button", { name: SWITCH })).toBeNull();
  });

  it("Canvas 因路径不在允许范围内被拒（OFFICE_PATH_DENIED）：静默进旧编辑器", async () => {
    openXlsxSessionHandle.mockRejectedValue(hostError(ERROR_CODE.OFFICE_PATH_DENIED));
    await renderBody();
    expect(reloadFromDisk).toHaveBeenCalledWith(PATH);
    expect(xlsxLegacyTabState(PATH)).toBe("ready");
    expect(legacyRendered()).toBe(true);
    expect(screen.queryByText(new RegExp(PARSE_FAILED))).toBeNull();
    expect(screen.queryByText(LEGACY_WORDING)).toBeNull();
  });

  it("其他错误码（文件损坏）不进旧编辑器，显示错误面板", async () => {
    openXlsxSessionHandle.mockRejectedValue(hostError(ERROR_CODE.OFFICE_XLSX_ZIP_CORRUPT));
    await renderBody();
    expect(screen.getByText(new RegExp(PARSE_FAILED))).toBeTruthy();
    expect(screen.getByRole("button", { name: REVEAL })).toBeTruthy();
    expect(screen.queryByRole("button", { name: SWITCH })).toBeNull();
    expect(xlsxLegacyTabState(PATH)).toBeNull();
    expect(reloadFromDisk).not.toHaveBeenCalled();
    expect(legacyRendered()).toBe(false);
  });
});
