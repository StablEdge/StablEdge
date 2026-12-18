// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { COLLAPSE_DURATION_MS } from "../../../shared/ui/Collapse";
import { bindReadingLock, notifyFollow } from "../render-window/readingPosition";

vi.mock("../../../components/Chat/chatCards", () => ({
  TodoListCard: () => null,
  AskQuestionCard: () => null,
  ToolPermissionCard: () => null,
  ToolCallBlock: () => <div data-testid="tool-block" />,
  PlanCard: () => null,
  WorkerGroupCard: () => null,
  CompactStatusCard: () => null,
  CompactDoneCard: () => null,
  RecoverableModelFailureCard: () => null,
}));

import { AssistantTurnBody } from "../../../components/Chat/AssistantTurnBody";

type Part = RenderTurn["parts"][number];

const FRAME_MS = 32;

function turnOf(parts: Part[]): RenderTurn {
  return { turnId: "turn-fold", role: "assistant", createdAt: 1, endedAt: 1, parts, toolCalls: [] };
}

function output(seqNo: number, content: string): Part {
  return { type: "output", seqNo, content } as Part;
}

function tool(seqNo: number, id: string): Part {
  return {
    type: "tool_call",
    seqNo,
    toolCalls: [{ toolCallId: id, toolName: "shell", input: "{}", output: "ok" }],
  } as Part;
}

const PARTS: Part[] = [
  output(1, "开头正文"),
  tool(2, "a"),
  output(3, "过程说明"),
  tool(4, "b"),
  output(5, "结尾正文"),
];

afterEach(() => {
  vi.useRealTimers();
});

describe("AssistantTurnBody 大折叠", () => {
  it("历史轮次：过程收进折叠且收起时不挂载，开头结尾正文留在外面，点开后渲染", () => {
    vi.useFakeTimers();
    render(<AssistantTurnBody turn={turnOf(PARTS)} />);

    const fold = screen.getByTestId("turn-process-fold");
    const trigger = fold.querySelector("button")!;
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("开头正文")).toBeInTheDocument();
    expect(screen.getByText("结尾正文")).toBeInTheDocument();
    expect(screen.queryByText("过程说明")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("tool-block")).toHaveLength(0);

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("过程说明")).toBeInTheDocument();
    expect(screen.getAllByTestId("tool-block").length).toBeGreaterThan(0);

    fireEvent.click(trigger);
    act(() => {
      vi.advanceTimersByTime(COLLAPSE_DURATION_MS + FRAME_MS);
    });
    expect(screen.queryByText("过程说明")).not.toBeInTheDocument();
  });

  it("流式中不折叠，各段平铺", () => {
    render(<AssistantTurnBody turn={turnOf(PARTS)} isStreaming />);

    expect(screen.queryByTestId("turn-process-fold")).not.toBeInTheDocument();
    expect(screen.getByText("过程说明")).toBeInTheDocument();
  });

  it("本次会话内流式结束：先展开出现，下一帧收起", () => {
    vi.useFakeTimers();
    const { rerender } = render(<AssistantTurnBody turn={turnOf(PARTS)} isStreaming />);
    rerender(<AssistantTurnBody turn={turnOf(PARTS)} isStreaming={false} />);

    const trigger = screen.getByTestId("turn-process-fold").querySelector("button")!;
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("过程说明")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(FRAME_MS);
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    act(() => {
      vi.advanceTimersByTime(COLLAPSE_DURATION_MS + FRAME_MS);
    });
    expect(screen.queryByText("过程说明")).not.toBeInTheDocument();
  });

  it.each(["scroll", "button"])("长流结束保留切片和正文，回底后才折叠：%s", (action) => {
    vi.useFakeTimers();
    const turn = turnOf(
      Array.from({ length: 61 }, (_, i) => (i % 2 ? tool(i, `t${i}`) : output(i, `正文-${i}`))),
    );
    const body = (streaming: boolean) => (
      <div data-chat-scroll-root="" data-testid="scroll-root">
        <AssistantTurnBody turn={turn} isStreaming={streaming} />
      </div>
    );
    const { rerender } = render(body(true));
    const root = screen.getByTestId("scroll-root");
    Object.defineProperty(root, "scrollHeight", { value: 4111 });
    Object.defineProperty(root, "clientHeight", { value: 640 });
    root.scrollTop = 3071;
    root.getBoundingClientRect = () => new DOMRect(0, 0, 600, 640);
    root.firstElementChild!.getBoundingClientRect = () => new DOMRect(0, -3000, 600, 4000);
    const lock = { current: true };
    const unbind = bindReadingLock(root, lock);
    const line = screen.getByText("正文-48");
    expect(screen.queryByText("正文-0")).toBeNull();
    rerender(body(false));
    act(() => {
      vi.advanceTimersByTime(COLLAPSE_DURATION_MS + FRAME_MS);
    });
    expect(screen.queryByTestId("turn-process-fold")).toBeNull();
    expect(screen.queryByText("正文-0")).toBeNull();
    expect(screen.getByText("正文-48")).toBe(line);
    root.scrollTop = root.scrollHeight - root.clientHeight;
    fireEvent.scroll(root);
    expect(screen.queryByTestId("turn-process-fold")).toBeNull();
    lock.current = false;
    if (action === "button") act(() => notifyFollow(root));
    else fireEvent.scroll(root);
    expect(screen.getByTestId("turn-process-fold").querySelector("button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText("正文-60")).toBeInTheDocument();
    unbind();
  });

  it("没有工具调用时不出现大折叠", () => {
    render(<AssistantTurnBody turn={turnOf([output(1, "只有正文")])} />);

    expect(screen.queryByTestId("turn-process-fold")).not.toBeInTheDocument();
  });

  it("foldProcess=false（成员过程视图）不套大折叠", () => {
    render(<AssistantTurnBody turn={turnOf(PARTS)} foldProcess={false} />);

    expect(screen.queryByTestId("turn-process-fold")).not.toBeInTheDocument();
    expect(screen.getByText("过程说明")).toBeInTheDocument();
  });
});
