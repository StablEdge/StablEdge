import { fireEvent, render, screen } from "@testing-library/react";
import type { NodeProps } from "@xyflow/react";
import type { ComponentProps } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { WorkflowNodeData } from "../../../../types/workflow";

const resolveHumanReview = vi.hoisted(() => vi.fn());

vi.mock("../../../flow/canvas/BaseFlowNode", () => ({
  BaseFlowNode: ({ id }: { id: string }) => <div data-testid={`node-${id}`}>node</div>,
}));
vi.mock("../../../flow/nodes/runners/humanReview", () => ({ resolveHumanReview }));

import { TaskFlowNode } from "./TaskFlowNode";

type TaskFlowNodeProps = ComponentProps<typeof TaskFlowNode>;

function nodeProps(data: Partial<WorkflowNodeData>): TaskFlowNodeProps {
  return {
    id: "review-1",
    type: "workflowNode",
    data: { nodeType: "human_review", label: "审核", config: {}, ...data } as WorkflowNodeData,
    selected: false,
    dragging: false,
    zIndex: 0,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    selectable: true,
    deletable: true,
    draggable: true,
  } as NodeProps<never> as TaskFlowNodeProps;
}

beforeAll(async () => {
  // Floating UI 的 size / shift 按 documentElement 的视口尺寸算，jsdom 默认是 0。
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 1280,
  });
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: 800,
  });
  await initI18n("zh-CN");
});

beforeEach(() => resolveHumanReview.mockClear());

function reviewPanel(): HTMLElement | null {
  return screen.queryByRole("dialog");
}

describe("TaskFlowNode 人工审核浮层", () => {
  it("非等待审批时不出浮层", () => {
    render(<TaskFlowNode {...nodeProps({ runStatus: "success" })} />);
    expect(screen.getByTestId("node-review-1")).toBeInTheDocument();
    expect(reviewPanel()).toBeNull();
  });

  it("等待审批时出浮层：不再用 z-10 覆盖层级，走浮层默认 z-index", () => {
    render(<TaskFlowNode {...nodeProps({ runStatus: "waiting_approval" })} />);
    const panel = reviewPanel();
    expect(panel).not.toBeNull();
    expect(panel?.className).not.toMatch(/(^|\s)z-\d+/);
    expect(Number(panel?.style.zIndex)).toBeGreaterThan(0);
  });

  it("通过 / 驳回按钮用主题语义色，并回传审批结果", () => {
    render(<TaskFlowNode {...nodeProps({ runStatus: "waiting_approval" })} />);
    const approve = screen.getByRole("button", { name: /通过/ });
    const reject = screen.getByRole("button", { name: /拒绝/ });
    // 通过 = 品牌主按钮；拒绝 = 中性描边，只在悬停时转 danger（常态不用浅底配语义色字）。
    expect(approve).toHaveClass("bg-brand", "text-on-accent", "hover:bg-brand-hover");
    expect(reject).toHaveClass("border-line", "bg-transparent", "text-fg-secondary");
    expect(reject).toHaveClass("hover:bg-danger-soft", "hover:text-danger");
    expect(`${approve.className} ${reject.className}`).not.toMatch(
      /(^|\s)(bg-success-soft|bg-danger-soft|text-success|text-danger)(\s|$)/,
    );
    expect(`${approve.className} ${reject.className}`).not.toMatch(/emerald|red-|text-white/);

    fireEvent.click(approve);
    expect(resolveHumanReview).toHaveBeenLastCalledWith("review-1", true);
    fireEvent.click(reject);
    expect(resolveHumanReview).toHaveBeenLastCalledWith("review-1", false);
  });
});
