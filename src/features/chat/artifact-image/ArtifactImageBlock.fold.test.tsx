// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../stores/chatStore";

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

vi.mock("../../../components/Chat/chatCards/ToolImageGrid", () => ({
  ToolImageGrid: ({ paths }: { paths: string[] }) => (
    <div data-testid="tool-image-grid">{paths.join("|")}</div>
  ),
}));

import { AssistantTurnBody } from "../../../components/Chat/AssistantTurnBody";

type Part = RenderTurn["parts"][number];

const DESIGN = "D:\\work\\design.png";

function turnOf(parts: Part[]): RenderTurn {
  return { turnId: "turn-art", role: "assistant", createdAt: 1, endedAt: 1, parts, toolCalls: [] };
}

function output(seqNo: number, content: string): Part {
  return { type: "output", seqNo, content };
}

function shell(seqNo: number): Part {
  const call = { toolCallId: `c${seqNo}`, toolName: "terminal", input: "{}", output: "ok" };
  return { type: "tool_call", seqNo, toolCalls: [call] };
}

function artifact(seqNo: number, paths: string[]): Part {
  return { type: "artifact_image", seqNo, toolCallId: `a${seqNo}`, paths };
}

const PARTS: Part[] = [
  output(1, "开头正文"),
  shell(2),
  artifact(3, [DESIGN]),
  shell(4),
  output(5, "结尾正文"),
];

describe("登记的图片在对话流里就地显示", () => {
  it("轮次结束、执行过程收起时，登记的图片仍在折叠外显示", () => {
    render(<AssistantTurnBody turn={turnOf(PARTS)} />);

    expect(screen.getAllByTestId("turn-process-fold")).toHaveLength(2);
    expect(screen.queryAllByTestId("tool-block")).toHaveLength(0);
    expect(screen.getByTestId("artifact-image-block")).toHaveTextContent(DESIGN);
  });

  it("连续几张登记的图片挨着显示，前后各一个折叠组，中间不插空组", () => {
    const other = "D:\\work\\other.png";
    const parts = [
      output(1, "开头正文"),
      shell(2),
      artifact(3, [DESIGN]),
      artifact(4, [other]),
      shell(5),
      output(6, "结尾正文"),
    ];
    render(<AssistantTurnBody turn={turnOf(parts)} />);

    expect(screen.getAllByTestId("turn-process-fold")).toHaveLength(2);
    const blocks = screen.getAllByTestId("artifact-image-block");
    expect(blocks.map((block) => block.textContent)).toEqual([DESIGN, other]);
  });

  it("流式中同样就地显示", () => {
    render(<AssistantTurnBody turn={turnOf(PARTS)} isStreaming />);

    expect(screen.getByTestId("artifact-image-block")).toHaveTextContent(DESIGN);
  });

  it("与本轮生图同一路径时只显示生图那一处", () => {
    const creative: Part = {
      type: "tool_call",
      seqNo: 2,
      toolCalls: [
        {
          toolCallId: "c2",
          toolName: "creative_image",
          input: "{}",
          output: `已生成 1 张图片\n路径: ${DESIGN}`,
        },
      ],
    };
    render(<AssistantTurnBody turn={turnOf([creative, artifact(3, [DESIGN])])} />);

    expect(screen.queryByTestId("artifact-image-block")).not.toBeInTheDocument();
  });
});
