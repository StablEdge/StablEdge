import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditChange } from "../../../generated/commands";

const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
    if (cmd === "edit_change_diff") return { original: "thread-base\n", modified: "now\n" };
    if (cmd === "git_file_baseline") return { found: true, content: "head-base\n" };
    return null;
  }),
);
vi.mock("../../../platform/invoke", () => ({ invokeCmd, CommandError: { is: () => false } }));
vi.mock("./SideBySideDiffView", () => ({
  SideBySideDiffView: (p: { original: string; layout: string; showHunks: boolean }) => (
    <div
      data-testid="diff-view"
      data-original={p.original}
      data-layout={p.layout}
      data-hunks={String(p.showHunks)}
    />
  ),
}));

import { useEditChangesStore } from "../../../stores/editChangesStore";
import { newFileTab } from "../../../stores/editorTabs";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { DIFF_LAYOUT, DIFF_SIDE_BY_SIDE_MIN_WIDTH, PREF_KEY_EDITOR_DIFF_LAYOUT } from "./constants";
import { useDiffViewStore } from "./diffViewStore";
import { SideBySideDiffPanel } from "./SideBySideDiffPanel";

const PATH = "D:/ws/a.ts";
const THREAD = "t1";
const CHANGE: EditChange = {
  path: PATH,
  kind: "modified",
  added: 1,
  removed: 1,
  churnAdded: 1,
  churnRemoved: 1,
  binary: false,
};
const TAB = { ...newFileTab(PATH), loading: false, content: "now\n", original: "now\n" };

function mockWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width,
  } as DOMRect);
}

function renderPanel(tab = TAB) {
  return render(
    <SideBySideDiffPanel tab={tab} threadId={THREAD} onChange={vi.fn()} onSave={vi.fn()} />,
  );
}

beforeEach(() => {
  invokeCmd.mockClear();
  useUiPreferences.setState({ values: {} });
  useDiffViewStore.setState({ byPath: {} });
  useEditChangesStore.setState({ changesByThread: { [THREAD]: [CHANGE] } });
  useDiffViewStore.getState().open(PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SideBySideDiffPanel", () => {
  it("有本对话改动时默认对比改动前，并给出 hunk 操作", async () => {
    mockWidth(DIFF_SIDE_BY_SIDE_MIN_WIDTH + 100);
    renderPanel();
    const view = await screen.findByTestId("diff-view");
    expect(view.dataset.original).toBe("thread-base\n");
    expect(view.dataset.layout).toBe(DIFF_LAYOUT.SIDE_BY_SIDE);
    expect(view.dataset.hunks).toBe("true");
  });

  it("切到 Git HEAD 基准：左侧换成 HEAD 内容，不给 hunk 操作", async () => {
    mockWidth(DIFF_SIDE_BY_SIDE_MIN_WIDTH + 100);
    renderPanel();
    await screen.findByTestId("diff-view");
    // 基准组：[本对话改动前, Git HEAD]；布局组：[并排, 单栏]。
    fireEvent.click(screen.getAllByRole("radio")[1]);
    await waitFor(() =>
      expect(screen.getByTestId("diff-view").dataset.original).toBe("head-base\n"),
    );
    expect(screen.getByTestId("diff-view").dataset.hunks).toBe("false");
  });

  it("没有本对话改动时只提供 HEAD 基准", async () => {
    useEditChangesStore.setState({ changesByThread: {} });
    renderPanel();
    const view = await screen.findByTestId("diff-view");
    expect(view.dataset.original).toBe("head-base\n");
    // 只剩一个基准选项 + 两个布局选项。
    expect(screen.getAllByRole("radio")).toHaveLength(3);
  });

  it("未保存时隐藏 hunk 操作（与单栏同口径）", async () => {
    renderPanel({ ...TAB, dirty: true });
    const view = await screen.findByTestId("diff-view");
    expect(view.dataset.hunks).toBe("false");
  });

  it("切换单栏写进 UI 偏好", async () => {
    renderPanel();
    await screen.findByTestId("diff-view");
    const radios = screen.getAllByRole("radio");
    fireEvent.click(radios[radios.length - 1]);
    expect(useUiPreferences.getState().values[PREF_KEY_EDITOR_DIFF_LAYOUT]).toBe(
      DIFF_LAYOUT.INLINE,
    );
    expect(screen.getByTestId("diff-view").dataset.layout).toBe(DIFF_LAYOUT.INLINE);
  });

  it("窄宽度自动退回单栏，但不改写偏好", async () => {
    mockWidth(DIFF_SIDE_BY_SIDE_MIN_WIDTH - 1);
    renderPanel();
    const view = await screen.findByTestId("diff-view");
    expect(view.dataset.layout).toBe(DIFF_LAYOUT.INLINE);
    expect(useUiPreferences.getState().values[PREF_KEY_EDITOR_DIFF_LAYOUT]).toBeUndefined();
  });

  it("退出对比清掉该标签的对比态", async () => {
    renderPanel();
    await screen.findByTestId("diff-view");
    const header = screen.getByTestId("diff-panel-header");
    const buttons = header.querySelectorAll("button:not([role=radio])");
    fireEvent.click(buttons[buttons.length - 1]);
    expect(useDiffViewStore.getState().byPath).toEqual({});
  });
});
