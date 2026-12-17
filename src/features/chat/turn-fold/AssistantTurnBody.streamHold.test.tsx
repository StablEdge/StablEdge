// @vitest-environment jsdom
/**
 * 内测反馈 0020 回归：贴底跟随时最新一轮不能因状态切换变矮。
 *
 * 0.4.4（6441fd38d）靠最新一轮 min-height 只增不减兜住；0.4.5（6fd25e44d）去掉了这层兜底，
 * 只把终端卡片改成不随运行态开合，思考预览、探索预览、等待提示仍会在流式中收起，整轮一缩一长，
 * 贴底的对话就上下跳。这里断言流式中这些块只开不收，轮次结束才统一放开。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";
import { COLLAPSE_DURATION_MS } from "../../../shared/ui/Collapse";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => (
    <div data-testid="chat-markdown">{content}</div>
  ),
}));

vi.mock("../../../components/Chat/useStreamingReveal", () => ({
  useStreamingReveal: (content: string) => ({ text: content, revealing: false }),
}));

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

vi.mock("../../../components/Chat/chatCards/ToolCallCards", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  CollapsibleToolCallGroup: ({
    autoExpanded,
    children,
  }: {
    autoExpanded: boolean;
    children: ReactNode;
  }) => (
    <div data-testid="reasoning-group" data-auto-expanded={String(autoExpanded)}>
      {children}
    </div>
  ),
}));

import { AssistantTurnBody } from "../../../components/Chat/AssistantTurnBody";

type Part = RenderTurn["parts"][number];

const WAITING = "等待下一步";

function turnOf(parts: Part[]): RenderTurn {
  return { turnId: "turn-0020", role: "assistant", createdAt: 1, endedAt: 1, parts, toolCalls: [] };
}

function thinking(seqNo: number, content: string): Part {
  return { type: "thinking", seqNo, content } as Part;
}

function output(seqNo: number, content: string): Part {
  return { type: "output", seqNo, content } as Part;
}

function readTool(seqNo: number, done: boolean): Part {
  return {
    type: "tool_call",
    seqNo,
    toolCalls: [
      {
        toolCallId: `read-${seqNo}`,
        toolName: "text_file",
        input: JSON.stringify({ action: "read", path: "a.txt" }),
        ...(done ? { output: "ok" } : {}),
      },
    ],
  } as Part;
}

function shellTool(seqNo: number, done: boolean): Part {
  return {
    type: "tool_call",
    seqNo,
    toolCalls: [
      {
        toolCallId: `shell-${seqNo}`,
        toolName: "shell",
        input: "{}",
        ...(done ? { output: "ok" } : {}),
      },
    ],
  } as Part;
}

function body(parts: Part[], isStreaming: boolean) {
  return (
    <AssistantTurnBody
      turn={turnOf(parts)}
      isStreaming={isStreaming}
      foldProcess={false}
      emptyStreamingFallback={<span>{WAITING}</span>}
    />
  );
}

/** 渲染一步并等过渡（开：下一帧；收：COLLAPSE_DURATION_MS 后卸载）走完。 */
function settle() {
  act(() => {
    vi.advanceTimersByTime(COLLAPSE_DURATION_MS + 50);
  });
}

function previews(): HTMLElement[] {
  return screen.queryAllByTestId("thinking-tail-preview");
}

function collapseState(el: Element): string | null {
  return el.closest("[data-state]")?.getAttribute("data-state") ?? null;
}

function waitingWrapper(): HTMLElement | null {
  return screen.queryByText(WAITING)?.parentElement ?? null;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("0020 思考结束：流式中预览不收起", () => {
  it("思考后接工具，思考预览保留到轮次结束", () => {
    const thought = thinking(1, "先看看目录结构");
    const { rerender } = render(body([thought], true));
    settle();
    expect(previews()).toHaveLength(1);

    rerender(body([thought, shellTool(2, false)], true));
    settle();
    expect(screen.getByText("tool.thinking")).toBeInTheDocument();
    const [preview] = previews();
    expect(preview).toHaveTextContent("先看看目录结构");
    expect(collapseState(preview)).toBe("open");

    rerender(body([thought, shellTool(2, true)], false));
    settle();
    expect(previews()).toHaveLength(0);
  });
});

describe("0020 探索换步：预览不随文字 / 工具交替开合", () => {
  it("预览在换到工具步时不收起，文字只在末尾追加", () => {
    const steps: Part[][] = [
      [readTool(1, false)],
      [readTool(1, true), thinking(2, "先查配置")],
      [readTool(1, true), thinking(2, "先查配置"), readTool(3, false)],
      [readTool(1, true), thinking(2, "先查配置"), readTool(3, true)],
      [readTool(1, true), thinking(2, "先查配置"), readTool(3, true), thinking(4, "再看入口")],
    ];
    const { rerender } = render(body(steps[0], true));
    settle();
    expect(previews()).toHaveLength(0);

    let lastText = "";
    for (const parts of steps.slice(1)) {
      rerender(body(parts, true));
      settle();
      const [preview] = previews();
      expect(preview).toBeDefined();
      expect(collapseState(preview)).toBe("open");
      const text = preview.textContent ?? "";
      expect(text.startsWith(lastText)).toBe(true);
      lastText = text;
    }
    expect(lastText).toContain("先查配置");
    expect(lastText).toContain("再看入口");

    // 探索段结束（后面接正文），轮次仍在流式：预览仍在。
    rerender(body([...steps[steps.length - 1], output(5, "结论如下")], true));
    settle();
    expect(screen.getByText("tool.exploreSummary")).toBeInTheDocument();
    expect(collapseState(previews()[0])).toBe("open");

    rerender(body([...steps[steps.length - 1], output(5, "结论如下")], false));
    settle();
    expect(previews()).toHaveLength(0);
  });

  it("点开探索后，推理结束不自动收回", () => {
    const head = [readTool(1, true), thinking(2, "先查配置")];
    const { rerender } = render(body(head, true));
    settle();
    fireEvent.click(screen.getByText("tool.exploring"));
    expect(screen.getByTestId("reasoning-group")).toHaveAttribute("data-auto-expanded", "true");

    // 推理已不是最后一段（loading=false），轮次仍在流式：保持展开。
    rerender(body([...head, readTool(3, false)], true));
    settle();
    expect(screen.getByTestId("reasoning-group")).toHaveAttribute("data-auto-expanded", "true");
  });
});

describe("0020 等待提示：占位保留到轮次结束", () => {
  it("提示出现过后，下一步开始时只隐藏内容、不收起高度", () => {
    const thought = thinking(1, "想一想");
    const { rerender } = render(body([thought, shellTool(2, true)], true));
    settle();
    expect(waitingWrapper()).not.toHaveClass("invisible");

    rerender(body([thought, shellTool(2, true), readTool(3, false)], true));
    settle();
    const wrapper = waitingWrapper();
    expect(wrapper).toHaveClass("invisible");
    expect(collapseState(wrapper!)).toBe("open");

    rerender(body([thought, shellTool(2, true), readTool(3, true)], true));
    settle();
    expect(waitingWrapper()).not.toHaveClass("invisible");

    rerender(body([thought, shellTool(2, true), readTool(3, true)], false));
    settle();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });
});

describe("0020 不变量：流式中最新一轮只长不缩", () => {
  it("整段流式过程中，打开过的折叠区不会被收起或卸载", () => {
    const sequence: Part[][] = [];
    const parts: Part[] = [];
    const push = (...next: Part[]) => {
      parts.push(...next);
      sequence.push([...parts]);
    };
    const replaceLast = (next: Part) => {
      parts[parts.length - 1] = next;
      sequence.push([...parts]);
    };
    push(thinking(1, "先看看目录"));
    push(readTool(2, false));
    replaceLast(readTool(2, true));
    push(thinking(3, "再查一下入口"));
    push(readTool(4, false));
    replaceLast(readTool(4, true));
    push(shellTool(5, false));
    replaceLast(shellTool(5, true));
    push(output(6, "结论如下"));

    const { container, rerender } = render(body([], true));
    settle();
    const seenOpen = new Set<Element>();
    const seenText = new Map<Element, string>();
    for (const step of sequence) {
      rerender(body(step, true));
      settle();
      for (const el of seenOpen) {
        expect(el.isConnected).toBe(true);
        expect(el.getAttribute("data-state")).toBe("open");
      }
      container.querySelectorAll('[data-state="open"]').forEach((el) => seenOpen.add(el));
      for (const preview of previews()) {
        const text = preview.textContent ?? "";
        expect(text.startsWith(seenText.get(preview) ?? "")).toBe(true);
        seenText.set(preview, text);
      }
    }
    // 思考预览、探索预览、等待提示占位都参与了这一轮。
    expect(seenOpen.size).toBeGreaterThanOrEqual(3);

    rerender(body(sequence[sequence.length - 1], false));
    settle();
    expect(previews()).toHaveLength(0);
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });
});
