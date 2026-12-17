import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import { i18n, initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../../stores/chatActions/chatGroupActions";
import { FoldedTabStack, MAX_STACK_LAYERS } from "./FoldedTabStack";
import { tabFoldMenuEntries } from "./tabFoldMenuEntries";
import { useTabFoldStore } from "./tabFoldStore";
import { useThreadLinkStore } from "../master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../master-slave/threadLinkApi";

function linkGroup(masterId: string, slaveId: string): ThreadLinkGroup {
  return {
    master_thread_id: masterId,
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: [
      {
        thread_id: slaveId,
        workspace_uuid: null,
        sort_order: 0,
        created_at_ms: 1,
        cross_workspace: false,
        report_state: null,
        report_seq: 0,
        report_at_ms: null,
      },
    ],
  };
}

vi.mock("../../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));

const G = DEFAULT_CHAT_GROUP_ID;
const IDS = ["a", "b", "c", "d", "e", "f", "g"];

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({
      id,
      title: `对话 ${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    openTabIds: ["a"],
    activeThreadId: "a",
    ...initialChatGroups(),
    streamingByThread: {},
    completedUnreadThreadIds: [],
    segmentsByThread: {},
    subagentTabs: {},
  });
  useTabFoldStore.setState({ foldedIds: [] });
  useThreadLinkStore.setState({ groups: {}, loaded: true, notice: null });
});

describe("FoldedTabStack", () => {
  it("没有收起的对话时不显示", () => {
    render(<FoldedTabStack groupId={G} />);
    expect(screen.queryByTestId("folded-tab-stack")).not.toBeInTheDocument();
  });

  it("层数随个数增加、最多叠 5 层，角标写总数，最前面是最近收起的", () => {
    useTabFoldStore.setState({ foldedIds: ["b", "c"] });
    const { rerender } = render(<FoldedTabStack groupId={G} />);
    expect(screen.getAllByTestId("folded-tab-stack-layer")).toHaveLength(2);
    expect(screen.getByTestId("folded-tab-stack-badge")).toHaveTextContent("2");
    expect(screen.getByTestId("folded-tab-stack")).toHaveTextContent("对话 c");

    useTabFoldStore.setState({ foldedIds: ["b", "c", "d", "e", "f", "g"] });
    rerender(<FoldedTabStack groupId={G} />);
    expect(screen.getAllByTestId("folded-tab-stack-layer")).toHaveLength(MAX_STACK_LAYERS);
    expect(screen.getByTestId("folded-tab-stack-badge")).toHaveTextContent("6");
    expect(screen.getByTestId("folded-tab-stack")).toHaveAccessibleName(
      "已收起 6 个对话，点击在标签栏展开",
    );
  });

  it("最前面一张是主对话时显示网络图标，普通对话仍是模式图标", () => {
    useThreadLinkStore.setState({ groups: { c: linkGroup("c", "d") } });
    useTabFoldStore.setState({ foldedIds: ["b", "c"] });
    const { rerender } = render(<FoldedTabStack groupId={G} />);
    const front = () => screen.getAllByTestId("folded-tab-stack-layer").at(-1) as HTMLElement;
    expect(front()).toHaveTextContent("对话 c");
    expect(front().querySelector('[data-testid="network-icon"]')).not.toBeNull();
    expect(front().querySelector('[data-testid="network-icon"]')).toHaveAttribute("width", "13");

    useTabFoldStore.setState({ foldedIds: ["c", "b"] });
    rerender(<FoldedTabStack groupId={G} />);
    expect(front()).toHaveTextContent("对话 b");
    expect(screen.queryByTestId("network-icon")).not.toBeInTheDocument();
  });

  it("Agent Lite 纯文本对话显示气泡图标，用过工具后恢复模式图标", () => {
    const segment = (
      id: string,
      role: "user" | "assistant",
      segType: "user" | "assistant_final" | "tool_call",
    ) => ({
      id,
      threadId: "b",
      turnId: "u1",
      seqNo: Number(id.slice(1)),
      createdAt: 1,
      role,
      segType,
      content: "",
    });
    const text = [segment("s1", "user", "user"), segment("s2", "assistant", "assistant_final")];
    useChatStore.setState({
      modeByThread: { b: "agent" },
      segmentsByThread: { b: text },
      hydratedRevisionByThread: { b: 1 },
    });
    useTabFoldStore.setState({ foldedIds: ["b"] });
    const { rerender } = render(<FoldedTabStack groupId={G} />);
    const front = () => screen.getAllByTestId("folded-tab-stack-layer").at(-1) as HTMLElement;
    expect(front().querySelector(".lucide-message-circle")).not.toBeNull();

    useChatStore.setState({
      segmentsByThread: { b: [...text, segment("s3", "assistant", "tool_call")] },
    });
    rerender(<FoldedTabStack groupId={G} />);
    expect(front().querySelector(".lucide-message-circle")).toBeNull();
    expect(front().querySelector(".lucide-layers")).not.toBeNull();
  });

  it("Agent Lite 对话的消息未加载时仍显示模式图标", () => {
    useChatStore.setState({ modeByThread: { b: "agent" }, segmentsByThread: {} });
    useTabFoldStore.setState({ foldedIds: ["b"] });
    render(<FoldedTabStack groupId={G} />);
    const front = screen.getAllByTestId("folded-tab-stack-layer").at(-1) as HTMLElement;
    expect(front.querySelector(".lucide-layers")).not.toBeNull();
  });

  it("点击后全部在标签栏展开，当前对话不变", async () => {
    const user = userEvent.setup();
    useTabFoldStore.setState({ foldedIds: ["b", "c", "x"] });
    render(<FoldedTabStack groupId={G} />);
    expect(screen.getByTestId("folded-tab-stack-badge")).toHaveTextContent("2");

    await user.click(screen.getByTestId("folded-tab-stack"));
    expect(useChatStore.getState().openTabIds).toEqual(["a", "b", "c"]);
    expect(useChatStore.getState().activeThreadId).toBe("a");
    expect(useTabFoldStore.getState().foldedIds).toEqual(["x"]);
    expect(screen.queryByTestId("folded-tab-stack")).not.toBeInTheDocument();
  });
});

describe("标签右键菜单里的收起项", () => {
  it("写明不能收起的原因与可收起数量", () => {
    const t = i18n.getFixedT("zh-CN", "workspace") as TFunction<"workspace">;
    useChatStore.setState({ openTabIds: ["a", "b", "c"] });
    const entries = tabFoldMenuEntries(useChatStore.getState(), G, "a", t);
    expect(entries).toEqual([
      expect.objectContaining({ key: "foldThis", disabled: true, hint: "当前对话" }),
      expect.objectContaining({ key: "foldIdle", disabled: false, hint: "2 个" }),
      expect.objectContaining({ key: "closeIdle", label: "关闭空闲对话", hint: "2 个" }),
    ]);

    useTabFoldStore.setState({ foldedIds: ["x"] });
    const withFolded = tabFoldMenuEntries(useChatStore.getState(), G, "b", t);
    expect(withFolded).toEqual([
      expect.objectContaining({ key: "foldThis", disabled: false, hint: undefined }),
      expect.objectContaining({ key: "foldIdle" }),
      expect.objectContaining({ key: "closeIdle" }),
      expect.objectContaining({ key: "unfoldAll", hint: "1 个" }),
    ]);
  });
});
