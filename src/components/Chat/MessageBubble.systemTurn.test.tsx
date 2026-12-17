/**
 * 系统轮（来信 / 后台送达 / 只有 definition 的轮次）不画空的用户气泡，只画系统提示行。
 * 走真实的 MessageBubble 分支和 NoticeStrip，只把重的子组件替换掉。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderTurn } from "../../entities/chat/types";
import type { PeerMessageView } from "../../generated/commands";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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

import { useChatStore } from "../../stores/chatStore";
import {
  EN_COMBINED_WAKE,
  EN_QUESTION_WAKE,
  EN_RESULTS_FOOTER,
  EN_SUBAGENT_HEADER,
  EN_SUBAGENT_WAKE,
  EN_TASK_WAKE,
} from "../../features/background-subagents/wakeTextTestFixtures";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../../features/chat/system-turn/constants";
import { scheduledDisplayContent } from "../../features/thread-schedule/scheduledTurnText";
import { MessageBubble } from "./MessageBubble";

const TID = "thread-b";
const SEG = "seg-user-1";

const userTurn = (over: Partial<RenderTurn>): RenderTurn => ({
  turnId: "turn-user-1",
  role: "user",
  createdAt: 1,
  endedAt: 1,
  userSegmentId: SEG,
  parts: [],
  toolCalls: [],
  ...over,
});

const peer: PeerMessageView = {
  id: "pm_1",
  chain_id: "c1",
  from_thread_id: "thread-a",
  from_title: "主对话",
  from_workspace_uuid: null,
  to_thread_id: TID,
  in_reply_to: null,
  hop: 0,
  body: "请看一下",
  created_at_ms: 1,
};

function seedSegment(metadata: Record<string, unknown>, content = "") {
  useChatStore.setState({
    threads: [{ id: "thread-a", title: "主对话", createdAt: 1, updatedAt: 1, cacheEpoch: 1 }],
    segmentsByThread: {
      [TID]: [
        {
          id: SEG,
          threadId: TID,
          turnId: "turn-user-1",
          seqNo: 1,
          createdAt: 1,
          role: "user",
          segType: "user",
          content,
          metadata,
        },
      ],
    },
  });
}

describe("MessageBubble 系统轮", () => {
  beforeEach(() => seedSegment({}));

  it("有正文的普通用户消息仍是用户气泡", () => {
    render(<MessageBubble turn={userTurn({ userText: "帮我看看" })} threadId={TID} />);
    expect(screen.getByTestId("user-bubble").textContent).toBe("帮我看看");
    expect(screen.queryByTestId("system-turn-notice")).toBeNull();
  });

  it("正文为空、只有 definition 的轮次不画空气泡，只画不可展开的来源行", () => {
    render(<MessageBubble turn={userTurn({ userText: "" })} threadId={TID} />);
    expect(screen.queryByTestId("user-bubble")).toBeNull();
    expect(screen.getByTestId("system-turn-generic").textContent).toContain(
      "systemTurn.genericTitle",
    );
    expect(screen.queryByTestId("notice-row-toggle")).toBeNull();
  });

  it("正文为空但带图片附件时仍是用户气泡", () => {
    render(
      <MessageBubble turn={userTurn({ userText: "", hasAttachments: true })} threadId={TID} />,
    );
    expect(screen.getByTestId("user-bubble")).toBeTruthy();
    expect(screen.queryByTestId("system-turn-notice")).toBeNull();
  });

  it("来信轮显示来源对话标题，点开看原文", () => {
    seedSegment({ systemOrigin: "peer_message", peerMessages: [peer] }, peer.body);
    render(
      <MessageBubble
        turn={userTurn({ userText: peer.body, systemOrigin: "peer_message" })}
        threadId={TID}
      />,
    );
    expect(screen.queryByTestId("user-bubble")).toBeNull();
    expect(screen.getByTestId("peer-thread-link").textContent).toBe("主对话");
  });

  it("来信元数据缺失时退回通用来信行，仍不画用户气泡", () => {
    render(
      <MessageBubble
        turn={userTurn({ userText: "原文", systemOrigin: "peer_message" })}
        threadId={TID}
      />,
    );
    expect(screen.queryByTestId("user-bubble")).toBeNull();
    const row = screen.getByTestId("system-turn-peer");
    expect(row.textContent).toContain("peer.badge");
    expect(screen.queryByText("原文")).toBeNull();
    fireEvent.click(screen.getByTestId("notice-row-toggle"));
    expect(screen.getByText("原文")).toBeTruthy();
  });

  it("子代理提问标题跨行时仍按条目显示，而不是空的提示条", () => {
    const text = [
      "【子代理提问】你派到后台的子代理暂停了：",
      "### builder「第一行\n第二行」提问\nworker_id: w1\n\n选 A 还是 B？",
      "回答后继续你手上的事。",
    ].join("\n\n");
    render(
      <MessageBubble
        turn={userTurn({ userText: text, systemOrigin: "subagent_results" })}
        threadId={TID}
      />,
    );
    expect(screen.getByTestId("subagent-wake-notice").textContent).toContain("第一行 第二行");
    expect(screen.queryByTestId("user-bubble")).toBeNull();
  });

  it("子代理送达解析不出条目时显示子代理名", () => {
    const text = "【后台子代理结论送达】结论：\n\n### researcher「没有收尾";
    render(
      <MessageBubble
        turn={userTurn({ userText: text, systemOrigin: "subagent_results" })}
        threadId={TID}
      />,
    );
    expect(screen.getByTestId("system-turn-subagent").textContent).toContain("researcher");
  });

  it("轮中送达的系统轮画同样的唤醒提示条，带段锚点并标轮中送达", () => {
    render(
      <MessageBubble
        turn={userTurn({
          turnId: "turn-assistant-1-steer-1",
          userText: EN_SUBAGENT_WAKE,
          systemOrigin: "subagent_results",
          midRound: true,
        })}
        threadId={TID}
      />,
    );
    const notice = screen.getByTestId("subagent-wake-notice");
    expect(notice.getAttribute("data-conversation-find-segment")).toBe(SEG);
    expect(screen.getByTestId("subagent-wake-midround")).toBeTruthy();
    expect(screen.queryByTestId("user-bubble")).toBeNull();
  });

  describe("轮中送达过的提问在唤醒轮重发", () => {
    /** 轮中送达段（seq 1）之后的唤醒轮用户段（seq 2，id = SEG）。 */
    function seedRedelivery(wakeText: string) {
      const user = { threadId: TID, createdAt: 1, role: "user", segType: "user" } as const;
      useChatStore.setState({
        segmentsByThread: {
          [TID]: [
            {
              ...user,
              id: "seg-mid",
              turnId: "turn-assistant-0-steer-1",
              seqNo: 1,
              content: EN_QUESTION_WAKE,
              metadata: {
                systemOrigin: "subagent_results",
                midRoundDelivery: { delivery_id: "d1", worker_ids: ["w9"] },
              },
            },
            { ...user, id: SEG, turnId: "turn-user-1", seqNo: 2, content: wakeText, metadata: {} },
          ],
        },
      });
    }
    const wakeTurn = (text: string) =>
      userTurn({ userText: text, systemOrigin: "subagent_results" });

    it("未答的提问只显示轮中那一条：只含该提问的唤醒轮不再画提示条", () => {
      seedRedelivery(EN_QUESTION_WAKE);
      render(<MessageBubble turn={wakeTurn(EN_QUESTION_WAKE)} threadId={TID} />);
      expect(screen.queryByTestId("subagent-wake-notice")).toBeNull();
      expect(screen.queryByTestId("user-bubble")).toBeNull();
    });

    it("唤醒轮同时带结论时只省掉重发的提问", () => {
      seedRedelivery(EN_COMBINED_WAKE);
      render(<MessageBubble turn={wakeTurn(EN_COMBINED_WAKE)} threadId={TID} />);
      const notice = screen.getByTestId("subagent-wake-notice");
      expect(notice.textContent).toContain("Price check for A");
      expect(notice.textContent).not.toContain("Restyle panel");
    });

    it("已答的提问不重发，唤醒轮的结论照常显示", () => {
      seedRedelivery(EN_SUBAGENT_WAKE);
      render(<MessageBubble turn={wakeTurn(EN_SUBAGENT_WAKE)} threadId={TID} />);
      expect(screen.getByTestId("subagent-wake-notice").textContent).toContain("Fix README");
    });

    it("没有轮中送达过时，唤醒轮的提问照常显示", () => {
      seedSegment({ systemOrigin: "subagent_results" }, EN_QUESTION_WAKE);
      render(<MessageBubble turn={wakeTurn(EN_QUESTION_WAKE)} threadId={TID} />);
      expect(screen.getByTestId("subagent-wake-notice").textContent).toContain("Restyle panel");
    });
  });

  it("问题已回答：行首写问题号与问题标题，多条时补 +N，点开看回答原文", () => {
    const body = "Q-3：选 A\n\nQ-4：先不改";
    seedSegment(
      {
        systemOrigin: "question_answer",
        questionAnswers: [
          { no: "Q-3", text: "选哪个方案\n两个方案的细节" },
          { no: "Q-4", text: "要不要改接口" },
        ],
      },
      body,
    );
    render(
      <MessageBubble
        turn={userTurn({ userText: body, systemOrigin: "question_answer" })}
        threadId={TID}
      />,
    );
    const row = screen.getByTestId("system-turn-question");
    expect(row.textContent).toContain("systemTurn.question");
    expect(row.textContent).toContain("Q-3 · 选哪个方案");
    expect(row.textContent).toContain("systemTurn.pin.more");
    expect(screen.queryByTestId("user-bubble")).toBeNull();
    expect(row.textContent).not.toContain("Q-4：先不改");
    fireEvent.click(screen.getByTestId("notice-row-toggle"));
    expect(row.textContent).toContain("Q-4：先不改");
  });

  it("问题已回答的引用缺失时标题退回回答首行", () => {
    render(
      <MessageBubble
        turn={userTurn({ userText: "Q-3：选 A", systemOrigin: "question_answer" })}
        threadId={TID}
      />,
    );
    const row = screen.getByTestId("system-turn-question");
    expect(row.textContent).toContain("Q-3：选 A");
    expect(row.textContent).not.toContain("systemTurn.pin.more");
  });

  it("定时轮画定时来源行，标题取正文首行", () => {
    render(
      <MessageBubble
        turn={userTurn({ userText: "## 早报\n汇总昨天的进展", systemOrigin: "scheduled_task" })}
        threadId={TID}
      />,
    );
    const row = screen.getByTestId("system-turn-schedule");
    expect(row.textContent).toContain("systemTurn.schedule");
    expect(row.textContent).toContain("早报");
    expect(screen.queryByTestId("user-bubble")).toBeNull();
  });

  it("投递器写的定时轮（⏰ 标题 ⏳）只画一条系统提示条，标题与延迟执行都在这一条里", () => {
    render(
      <MessageBubble
        turn={userTurn({
          userText: scheduledDisplayContent("早报", "汇总昨天的进展", true),
          systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
        })}
        threadId={TID}
      />,
    );
    expect(screen.getAllByTestId("system-turn-notice")).toHaveLength(1);
    const row = screen.getByTestId("system-turn-schedule");
    expect(row.textContent).toContain("早报");
    expect(row.textContent).toContain("thread_schedule.delayed");
    expect(row.textContent).not.toContain("⏰");
  });

  // 英文定稿（5831152d9）之前解析不出条目，会退回 FallbackSystemRow 并露出整段原文。
  it.each([
    ["subagent results", EN_SUBAGENT_WAKE, "Price check for A"],
    ["task results", EN_TASK_WAKE, "npm test"],
    ["question", EN_QUESTION_WAKE, "Restyle panel"],
  ])("英文送达（%s）走结构化唤醒条目，不退回通用系统行", (_label, text, title) => {
    render(<MessageBubble turn={userTurn({ userText: text })} threadId={TID} />);
    const notice = screen.getByTestId("subagent-wake-notice");
    expect(notice.textContent).toContain(title);
    expect(notice.textContent).not.toContain(EN_SUBAGENT_HEADER);
    expect(notice.textContent).not.toContain(EN_RESULTS_FOOTER);
    expect(screen.queryByTestId("system-turn-notice")).toBeNull();
    expect(screen.queryByTestId("user-bubble")).toBeNull();
  });
});
