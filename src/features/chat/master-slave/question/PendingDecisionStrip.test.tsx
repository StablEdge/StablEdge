import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { ChatSegment } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import type { PendingDecision } from "../../decision-card/pendingDecisionModel";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { useThreadLinkStore } from "../threadLinkStore";
import { useQuestionStore } from "./questionStore";
import { makeMirror, makeQuestion } from "./questionTestFixtures";
import { pendingSourceTitles, usePendingStripStore } from "./pendingStrip";
import { PendingDecisionStrip } from "./PendingDecisionStrip";

const openQuestionPanel = vi.fn();
vi.mock("./questionNavigation", () => ({
  openQuestionPanel: (masterId: string) => openQuestionPanel(masterId),
}));
const revealDecision = vi.fn((_decision: PendingDecision) => undefined);
vi.mock("../../decision-card/revealDecision", () => ({
  revealDecision: (decision: PendingDecision) => revealDecision(decision),
}));

function linkGroup(): ThreadLinkGroup {
  return {
    master_thread_id: "m",
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: ["s1", "s2"].map((id, i) => ({
      thread_id: id,
      workspace_uuid: null,
      sort_order: i,
      created_at_ms: 1,
      cross_workspace: false,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

function setQuestions(pendingCount: number, questions = [makeQuestion()]) {
  act(() => {
    useQuestionStore.setState({ byMaster: { m: { questions, pendingCount, loaded: true } } });
  });
}

function permission(threadId: string, id: string, seqNo: number, status?: string): ChatSegment {
  return {
    id,
    threadId,
    turnId: "turn-1",
    seqNo,
    createdAt: seqNo,
    role: "assistant",
    segType: "tool_permission",
    content: "",
    metadata: {
      approvalId: `${threadId}:shell_execute:${id}`,
      toolName: "shell_execute",
      toolInput: { command: `npm run ${id}` },
      ...(status ? { status } : {}),
    },
  };
}

function setSegments(threadId: string, segments: ChatSegment[]) {
  act(() => {
    useChatStore.setState({ segmentsByThread: { [threadId]: segments } });
  });
}

const strip = () => screen.getByTestId("pending-decision-strip");
const revealedIds = () => revealDecision.mock.calls.map(([decision]) => decision.id);

beforeAll(async () => {
  await initI18n("zh-CN");
});

const load = vi.fn((_masterId: string) => Promise.resolve());

beforeEach(() => {
  openQuestionPanel.mockReset();
  revealDecision.mockClear();
  load.mockClear();
  useQuestionStore.setState({ load });
  usePendingStripStore.setState({ collapsed: {} });
  useThreadLinkStore.setState({ groups: { m: linkGroup() }, loaded: true, notice: null });
  useChatStore.setState({
    threads: [
      { id: "m", title: "主", createdAt: 1, updatedAt: 1, workspaceUuid: null },
      { id: "s2", title: "从二", createdAt: 1, updatedAt: 1, workspaceUuid: null },
    ],
    segmentsByThread: {},
    renderPagesByThread: {},
    streamingByThread: {},
  });
  setQuestions(0, []);
});

describe("pendingSourceTitles", () => {
  const titleOf = (id: string) => (id === "s2" ? "从二" : "");

  it("优先 source_title，否则按来源对话取标题；去重并跳过主对话自己记的", () => {
    const questions = [
      makeQuestion({ id: "a", source_thread_id: "s1", source_title: "从一" }),
      makeQuestion({ id: "b", source_thread_id: "s1", source_title: "从一" }),
      makeQuestion({ id: "c", source_thread_id: "s2", source_title: null }),
      makeQuestion({ id: "d", source_thread_id: "m", source_title: "主对话" }),
      makeQuestion({ id: "e", source_thread_id: "s3", status: "answered", source_title: "已答" }),
    ];
    expect(pendingSourceTitles(questions, "m", titleOf)).toEqual({
      titles: ["从一", "从二"],
      overflow: 0,
    });
  });

  it("超出上限计入 overflow；没有可用标题时为空", () => {
    const many = ["x1", "x2", "x3", "x4"].map((id) =>
      makeQuestion({ id, source_thread_id: id, source_title: id }),
    );
    expect(pendingSourceTitles(many, "m", titleOf, 3)).toEqual({
      titles: ["x1", "x2", "x3"],
      overflow: 1,
    });
    expect(
      pendingSourceTitles(
        [makeQuestion({ source_thread_id: "s9", source_title: null })],
        "m",
        titleOf,
      ),
    ).toEqual({ titles: [], overflow: 0 });
  });
});

describe("PendingDecisionStrip · 主对话", () => {
  it("中性细条：蓝色「N 件待确认」标签 + 当前卡 + 位置 + 上一条 / 下一条，不再用黄色", async () => {
    setQuestions(2, [
      makeMirror({ id: "cmd", created_at_ms: 1, source_excerpt: "npm run build" }),
      makeQuestion({
        id: "b",
        no: 2,
        title: "要不要备份",
        source_thread_id: "s2",
        created_at_ms: 2,
      }),
    ]);
    render(<PendingDecisionStrip threadId="m" />);
    const tag = screen.getByText("2 件待确认");
    expect(tag).toHaveAttribute("data-status-tone", "wait");
    expect(screen.getByTestId("pending-decision-current")).toHaveTextContent(
      "代码执行确认 · npm run build",
    );
    expect(screen.getByTestId("pending-decision-position")).toHaveTextContent("1/2");
    expect(strip().outerHTML).not.toMatch(/warning/);

    await userEvent.click(screen.getByRole("button", { name: "下一条" }));
    await userEvent.click(screen.getByRole("button", { name: "下一条" }));
    expect(screen.getByTestId("pending-decision-current")).toHaveTextContent("Q-2 · 要不要备份");
    expect(screen.getByTestId("pending-decision-position")).toHaveTextContent("2/2");
    await userEvent.click(screen.getByRole("button", { name: "上一条" }));
    expect(revealedIds()).toEqual(["cmd", "b", "cmd"]);
  });

  it("来源不占条上的位置，放进悬停说明", () => {
    setQuestions(2, [
      makeQuestion({ id: "a", source_thread_id: "s1", source_title: "珠峰地图" }),
      makeQuestion({ id: "b", source_thread_id: "s2", source_title: null }),
    ]);
    render(<PendingDecisionStrip threadId="m" />);
    expect(strip()).toHaveAttribute("title", "2 件事等你确定 · 来自「珠峰地图」「从二」");
    expect(strip()).not.toHaveTextContent("来自");
  });

  it("只剩一件时上一条 / 下一条换成「查看」，点了定位那一件", async () => {
    setQuestions(1, [makeQuestion({ id: "only", source_thread_id: "m" })]);
    render(<PendingDecisionStrip threadId="m" />);
    expect(screen.queryByTestId("pending-decision-position")).toBeNull();
    expect(screen.queryByRole("button", { name: "下一条" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "查看" }));
    expect(revealedIds()).toEqual(["only"]);
  });

  it("表里有待答数但条目还没读到：「查看」打开待确定", async () => {
    setQuestions(1, []);
    render(<PendingDecisionStrip threadId="m" />);
    expect(screen.getByText("1 件待确认")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "查看" }));
    expect(openQuestionPanel).toHaveBeenCalledWith("m");
  });

  it("没有待答或没有对话时不出现", () => {
    const { unmount } = render(<PendingDecisionStrip threadId="m" />);
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
    unmount();
    render(<PendingDecisionStrip threadId={null} />);
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
  });

  it("从对话提的问题记在主对话组里：主对话按表统计，从对话自己消息流里没卡就不出现", () => {
    setQuestions(1, [makeQuestion({ master_thread_id: "m", source_thread_id: "s1" })]);
    const { unmount } = render(<PendingDecisionStrip threadId="s1" />);
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
    unmount();
    render(<PendingDecisionStrip threadId="m" />);
    expect(strip()).toHaveTextContent("1 件待确认");
  });
});

describe("PendingDecisionStrip · 普通对话", () => {
  it("按本对话消息流里还在等的卡统计，不读宿主问题表", async () => {
    setSegments("plain", [
      permission("plain", "build", 2),
      permission("plain", "lint", 5),
      permission("plain", "done", 1, "approved"),
    ]);
    render(<PendingDecisionStrip threadId="plain" />);
    expect(strip()).toHaveTextContent("2 件待确认");
    expect(strip()).toHaveAttribute("title", "2 件事等你确定");
    expect(screen.getByTestId("pending-decision-current")).toHaveTextContent(
      "代码执行确认 · npm run build",
    );
    expect(load).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("pending-decision-current"));
    expect(revealDecision.mock.calls[0]?.[0].target).toEqual({
      kind: "segment",
      threadId: "plain",
      segmentId: "build",
    });
  });

  it("点过导航后处理完当前那张，自动指向下一张", async () => {
    setSegments("plain", [permission("plain", "build", 2), permission("plain", "lint", 5)]);
    render(<PendingDecisionStrip threadId="plain" />);
    await userEvent.click(screen.getByRole("button", { name: "下一条" }));
    setSegments("plain", [
      permission("plain", "build", 2, "approved"),
      permission("plain", "lint", 5),
    ]);
    expect(strip()).toHaveTextContent("1 件待确认");
    expect(screen.getByTestId("pending-decision-current")).toHaveTextContent("npm run lint");
    expect(revealedIds()).toEqual(["build", "lint"]);
  });

  it("处理完最后一张先隐身占位，下一轮开始才收起", () => {
    setSegments("plain", [permission("plain", "build", 2)]);
    render(<PendingDecisionStrip threadId="plain" />);
    const node = strip();
    setSegments("plain", [permission("plain", "build", 2, "approved")]);
    expect(strip()).toBe(node);
    expect(node).toHaveAttribute("data-reserved", "true");
    expect(node.className).toContain("invisible");
    act(() => {
      useChatStore.setState({ streamingByThread: { plain: {} as never } });
    });
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
  });

  it("从对话自己消息流里有卡时也提示", () => {
    setSegments("s1", [permission("s1", "deploy", 3)]);
    render(<PendingDecisionStrip threadId="s1" />);
    expect(strip()).toHaveTextContent("1 件待确认");
  });

  it("子代理线程不出现", () => {
    const subagentId = "subagent-w1";
    setSegments(subagentId, [permission(subagentId, "x", 1)]);
    render(<PendingDecisionStrip threadId={subagentId} />);
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
  });
});

describe("PendingDecisionStrip · 收起", () => {
  it("收起后只剩状态标签；收起状态记在会话内存里", async () => {
    setSegments("plain", [permission("plain", "build", 2), permission("plain", "lint", 5)]);
    const { unmount } = render(<PendingDecisionStrip threadId="plain" />);
    await userEvent.click(screen.getByRole("button", { name: "收起提醒" }));
    expect(usePendingStripStore.getState().collapsed.plain).toBe(true);
    expect(strip()).toHaveAttribute("data-collapsed", "true");
    expect(screen.getByText("2 件待确认")).toBeInTheDocument();
    expect(screen.queryByTestId("pending-decision-current")).toBeNull();
    expect(screen.queryByRole("button", { name: "下一条" })).toBeNull();
    unmount();
    render(<PendingDecisionStrip threadId="plain" />);
    expect(strip()).toHaveAttribute("data-collapsed", "true");
    await userEvent.click(screen.getByRole("button", { name: "展开提醒" }));
    expect(screen.getByTestId("pending-decision-current")).toHaveTextContent("npm run build");
  });
});
