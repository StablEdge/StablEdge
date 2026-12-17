// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../../entities/chat/renderTypes";
import { ASSISTANT_MESSAGE_CLASS } from "../../../shared/theme/constants";
import { TurnBlock } from "./TurnBlock";

vi.mock("../../../components/Chat/MessageBubble", () => ({
  MessageBubble: () => <div data-testid="bubble" />,
}));
vi.mock("../../agent-outputs/turn-end/TurnEndArtifacts", () => ({
  TurnEndArtifacts: () => <div data-testid="artifacts" />,
}));

function makeTurn(turnId: string, role: RenderTurn["role"]): RenderTurn {
  return { turnId, role, createdAt: 1, endedAt: 1, parts: [], toolCalls: [] };
}

function renderTurn(turn: RenderTurn) {
  return render(
    <TurnBlock
      turn={turn}
      threadId="t1"
      isStreaming={false}
      currentStreamingTurnId={null}
      onFillInput={vi.fn()}
      onQuoteMessage={vi.fn()}
      onExecutePlan={vi.fn()}
      onRevisePlan={vi.fn()}
    />,
  );
}

describe("TurnBlock 的 AI 回复底板", () => {
  it("助手轮的根只挂底板类，并把产物卡包在底板里", () => {
    const { container } = renderTurn(makeTurn("a1", "assistant"));
    const root = container.querySelector('[data-turn-id="a1"]')!;
    expect(root.getAttribute("class")).toBe(ASSISTANT_MESSAGE_CLASS);
    expect(root.querySelector('[data-testid="artifacts"]')).not.toBeNull();
    expect(container.querySelectorAll(`.${ASSISTANT_MESSAGE_CLASS}`)).toHaveLength(1);
  });

  it("用户轮不挂底板类", () => {
    const { container } = renderTurn(makeTurn("u1", "user"));
    const root = container.querySelector('[data-turn-id="u1"]')!;
    expect(root.hasAttribute("class")).toBe(false);
    expect(container.querySelector(`.${ASSISTANT_MESSAGE_CLASS}`)).toBeNull();
  });
});
