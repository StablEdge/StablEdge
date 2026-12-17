import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import {
  GRAPH_TOOLBAR_BUTTON_IDLE_CLASS,
  GRAPH_TOOLBAR_BUTTON_ON_CLASS,
  GRAPH_TOOLBAR_FOCUS_CLASS,
} from "./graphChromeConstants";
import { TaskGraphEditorToolbar } from "./TaskGraphEditorToolbar";

beforeAll(async () => {
  await initI18n("zh-CN");
});

function renderToolbar(builderOpen: boolean, onToggleBuilder = vi.fn()) {
  render(
    <TaskGraphEditorToolbar
      meta={{
        name: "流程",
        description: "",
        scheduleKind: "none",
        scheduleExpr: "",
        enabled: true,
      }}
      saving={false}
      running={false}
      nodeCount={2}
      builderOpen={builderOpen}
      parentLabel={null}
      onMetaChange={vi.fn()}
      onExitSubgraph={vi.fn()}
      onRequestRun={vi.fn()}
      onAutoLayout={vi.fn()}
      onToggleBuilder={onToggleBuilder}
      onSave={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  return screen.getByTestId("graph-builder-toggle");
}

const ON_CLASSES = GRAPH_TOOLBAR_BUTTON_ON_CLASS.split(" ");
const FOCUS_CLASSES = GRAPH_TOOLBAR_FOCUS_CLASS.split(" ");

describe("TaskGraphEditorToolbar", () => {
  it("「AI 搭建」面板关着时按钮是普通描边态，aria-pressed=false", () => {
    const toggle = renderToolbar(false);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveClass(...GRAPH_TOOLBAR_BUTTON_IDLE_CLASS.split(" "));
    expect(toggle).not.toHaveClass("bg-surface-active");
  });

  it("面板开着时按钮换成选中态（浅底 + 正文色），不用品牌色", () => {
    const onToggle = vi.fn();
    const toggle = renderToolbar(true, onToggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveClass(...ON_CLASSES);
    expect(toggle).not.toHaveClass("text-fg-muted");
    expect(toggle.className).not.toMatch(/brand|blue/);
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("顶栏每颗按钮都有统一的键盘焦点环，不露出 WebView 自带的白色焦点框", () => {
    renderToolbar(false);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      expect(button).toHaveClass(...FOCUS_CLASSES);
    }
  });
});
