/**
 * 插件发起的用户消息：默认路径的用户气泡外包一层来源说明；没有来源时不包。
 * 走真实的 MessageBubble 分支，只把重的子组件替换掉（同 MessageBubble.systemTurn.test）。
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../entities/chat/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name === undefined ? key : `${key}|${options.name}`,
  }),
}));
vi.mock("./ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("./UserMessageBubble", () => ({
  UserMessageBubble: ({ turn }: { turn: RenderTurn }) => (
    <div data-testid="user-bubble">{turn.userText}</div>
  ),
}));
vi.mock("./AssistantTurnBody", () => ({ AssistantTurnBody: () => null }));
vi.mock("../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, { getState: () => ({}) }),
}));

import { META_PLUGIN_ORIGIN } from "../../entities/chat/pluginOrigin";
import { useChatStore } from "../../stores/chatStore";
import { MessageBubble } from "./MessageBubble";

const TID = "thread-plugin";
const SEG = "seg-user-plugin";
const PLUGIN_ID = "acme.meter";

const userTurn: RenderTurn = {
  turnId: "turn-user-plugin",
  role: "user",
  createdAt: 1,
  endedAt: 1,
  userSegmentId: SEG,
  userText: "summarize this page",
  parts: [],
  toolCalls: [],
};

function seedSegment(metadata: Record<string, unknown>): void {
  useChatStore.setState({
    segmentsByThread: {
      [TID]: [
        {
          id: SEG,
          threadId: TID,
          turnId: userTurn.turnId,
          seqNo: 1,
          createdAt: 1,
          role: "user",
          segType: "user",
          content: userTurn.userText ?? "",
          metadata,
        },
      ],
    },
  });
}

describe("MessageBubble 插件来源", () => {
  afterEach(() => {
    useChatStore.setState({ segmentsByThread: {} });
  });

  it("带 pluginOrigin 的用户消息在气泡上方标来源，气泡本身照常渲染", () => {
    seedSegment({ chatMode: "agent", [META_PLUGIN_ORIGIN]: { pluginId: PLUGIN_ID, runId: "r1" } });
    render(<MessageBubble turn={userTurn} threadId={TID} />);
    const frame = screen.getByTestId("plugin-origin");
    expect(frame.textContent).toContain(`message.origin.plugin|${PLUGIN_ID}`);
    expect(frame.contains(screen.getByTestId("user-bubble"))).toBe(true);
    expect(screen.queryByTestId("system-turn-notice")).toBeNull();
  });

  it("没有 pluginOrigin 时不标来源", () => {
    seedSegment({ chatMode: "agent" });
    render(<MessageBubble turn={userTurn} threadId={TID} />);
    expect(screen.queryByTestId("plugin-origin")).toBeNull();
    expect(screen.getByTestId("user-bubble").textContent).toBe(userTurn.userText);
  });
});
