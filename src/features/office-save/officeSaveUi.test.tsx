/**
 * 未保存确认框、保存按钮、编辑器版本下拉的渲染与交互（45-3）。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OfficeVersionDropdown } from "../../components/editor/office/OfficeVersionDropdown";
import type { OfficeVersionRecord } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { OFFICE_MANUAL_SAVE_ACTION, OFFICE_PRE_WRITE_ACTION } from "./constants";
import { OfficeSaveControls } from "./OfficeSaveControls";
import { OfficeUnsavedDialogHost } from "./OfficeUnsavedDialogHost";
import { useOfficeUnsavedGuardStore } from "./officeUnsavedGuard";

const pendingTarget = vi.hoisted(() => ({
  value: { change: undefined as unknown, ownerLabel: null as string | null },
}));
vi.mock("../editor/pending-edits/usePendingEditTarget", () => ({
  usePendingEditTarget: () => pendingTarget.value,
}));

const PPTX = "C:/w/deck.pptx";
const DOCX = "C:/w/sub/report.docx";
const SAVE_ERROR = "磁盘已满";
const CREATED_AT_MS = 1_700_000_000_000;
const BYTE_SIZE = 12;

function versionRecord(versionId: string, actionName: string, threadId: string) {
  return {
    versionId,
    threadId,
    turnId: null,
    toolCallId: null,
    toolName: "office_pptx",
    actionName,
    path: PPTX,
    ext: "pptx",
    beforeHash: null,
    afterHash: "h",
    byteSize: BYTE_SIZE,
    createdAtMs: CREATED_AT_MS,
  } satisfies OfficeVersionRecord;
}

function setPending(paths: string[], patch: { saving?: boolean; error?: string } = {}) {
  const resolve = vi.fn();
  act(() =>
    useOfficeUnsavedGuardStore.setState({
      pending: { paths, resolve },
      saving: patch.saving ?? false,
      error: patch.error ?? "",
    }),
  );
  return resolve;
}

beforeEach(async () => {
  await initI18n("zh-CN");
  pendingTarget.value = { change: undefined, ownerLabel: null };
  useOfficeUnsavedGuardStore.setState({ pending: null, saving: false, error: "" });
});

describe("OfficeUnsavedDialogHost", () => {
  it("没有待确认请求时不渲染", () => {
    render(<OfficeUnsavedDialogHost />);
    expect(screen.queryByText("有未保存的修改")).not.toBeInTheDocument();
  });

  it("单个文件显示文件名，「取消」按钮结束确认", () => {
    render(<OfficeUnsavedDialogHost />);
    const resolve = setPending([PPTX]);
    expect(screen.getByText("有未保存的修改")).toBeInTheDocument();
    expect(screen.getByText(/「deck\.pptx」有未保存的修改/)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    const cancelButtons = screen.getAllByRole("button", { name: "取消" });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    expect(resolve).toHaveBeenCalledWith("cancelled");
    expect(useOfficeUnsavedGuardStore.getState().pending).toBeNull();
  });

  it("多个文件显示数量与文件名列表，失败原因以 alert 呈现", () => {
    render(<OfficeUnsavedDialogHost />);
    setPending([PPTX, DOCX], { error: SAVE_ERROR });
    expect(screen.getByText(/2 个文件有未保存的修改/)).toBeInTheDocument();
    expect(screen.getByText("deck.pptx")).toBeInTheDocument();
    expect(screen.getByText("report.docx")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(SAVE_ERROR);
  });

  it("保存中按钮禁用并显示「保存中…」", () => {
    render(<OfficeUnsavedDialogHost />);
    setPending([PPTX], { saving: true });
    expect(screen.getByRole("button", { name: "保存中…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "不保存" })).toBeDisabled();
  });
});

describe("OfficeSaveControls", () => {
  it("没有未保存修改时禁用；有修改时点击触发保存", () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <OfficeSaveControls path={PPTX} dirty={false} saving={false} saveError="" onSave={onSave} />,
    );
    const button = screen.getByRole("button", { name: "保存" });
    expect(button).toBeDisabled();
    rerender(<OfficeSaveControls path={PPTX} dirty saving={false} saveError="" onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("保存中显示「保存中…」且禁用；失败原因可见", () => {
    render(<OfficeSaveControls path={PPTX} dirty saving saveError={SAVE_ERROR} onSave={vi.fn()} />);
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByText("保存中…")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(SAVE_ERROR);
  });

  it("别的对话也在改这个文件时显示提示", () => {
    pendingTarget.value = { change: { path: PPTX }, ownerLabel: "周报对话" };
    render(<OfficeSaveControls path={PPTX} dirty saving={false} saveError="" onSave={vi.fn()} />);
    expect(screen.getByText(/周报对话/)).toBeInTheDocument();
  });
});

describe("OfficeVersionDropdown", () => {
  function renderDropdown(props: Partial<Parameters<typeof OfficeVersionDropdown>[0]> = {}) {
    const onRestore = vi.fn();
    render(
      <OfficeVersionDropdown
        open
        loading={false}
        records={[]}
        error=""
        onToggle={vi.fn()}
        onRestore={onRestore}
        {...props}
      />,
    );
    return onRestore;
  }

  it("空列表显示空态", () => {
    renderDropdown();
    expect(screen.getByText("Office 版本")).toBeInTheDocument();
    expect(screen.getByText("暂无版本记录")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  });

  it("出错时显示错误而不是列表", () => {
    renderDropdown({ error: SAVE_ERROR, records: [versionRecord("1", "x", "t1")] });
    expect(screen.getByText(SAVE_ERROR)).toBeInTheDocument();
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  });

  it("跨对话版本都列出，点「恢复」回传整条记录（含 threadId）", () => {
    const manual = versionRecord("2", OFFICE_MANUAL_SAVE_ACTION, "office-manual");
    const baseline = versionRecord("1", OFFICE_PRE_WRITE_ACTION, "thread-a");
    const onRestore = renderDropdown({ records: [manual, baseline] });
    expect(screen.getByText("手动保存")).toBeInTheDocument();
    expect(screen.getByText("Agent 修改前的原文件")).toBeInTheDocument();
    const restoreButtons = screen.getAllByRole("menuitem", { name: "恢复" });
    expect(restoreButtons).toHaveLength(2);
    fireEvent.click(restoreButtons[1]);
    expect(onRestore).toHaveBeenCalledWith(baseline);
  });

  it("加载中触发按钮禁用", () => {
    renderDropdown({ open: false, loading: true });
    expect(screen.getByRole("button")).toBeDisabled();
  });
});
