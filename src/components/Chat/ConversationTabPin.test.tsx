import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useChatStore } from "../../stores/chatStore";
import {
  DEFAULT_CHAT_GROUP_ID,
  initialChatGroups,
} from "../../stores/chatActions/chatGroupActions";
import { useThreadLinkStore } from "../../features/chat/master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../../features/chat/master-slave/threadLinkApi";
import { PINNED_TAB_ICON_SIZE, PinnedTabMark } from "../../features/chat/tab-pin/PinnedTabMark";
import { ConversationTabContextMenu } from "./ConversationTabContextMenu";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const G = DEFAULT_CHAT_GROUP_ID;
const IDS = ["m", "s1", "a", "b"];
const ANCHOR = { x: 1, y: 1 };

function linkGroup(): ThreadLinkGroup {
  return {
    master_thread_id: "m",
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: [
      {
        thread_id: "s1",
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

function Menu({ tabId }: { tabId: string }) {
  const tabIds = useChatStore((s) => s.openTabIds);
  return (
    <ConversationTabContextMenu
      menu={{ tabId, ...ANCHOR }}
      groupId={G}
      tabIds={tabIds}
      groupCount={1}
      onClose={() => undefined}
    />
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 })),
    openTabIds: ["a", "m", "s1", "b"],
    pinnedTabIds: [],
    activeThreadId: "a",
    ...initialChatGroups(),
    streamingByThread: {},
    segmentsByThread: {},
    renderPagesByThread: {},
    subagentTabs: {},
  });
  useThreadLinkStore.setState({ groups: { m: linkGroup() }, loaded: true, notice: null });
});

describe("对话标签右键「前置标签页」", () => {
  it("普通标签显示「前置标签页」，前置后显示「取消前置」并移到最前", async () => {
    const { unmount } = render(<Menu tabId="b" />);
    await userEvent.click(screen.getByRole("menuitem", { name: "前置标签页" }));
    expect(useChatStore.getState().openTabIds).toEqual(["b", "a", "m", "s1"]);
    unmount();

    render(<Menu tabId="b" />);
    await userEvent.click(screen.getByRole("menuitem", { name: "取消前置" }));
    expect(useChatStore.getState().openTabIds).toEqual(["b", "a", "m", "s1"]);
    expect(useChatStore.getState().pinnedTabIds).toEqual([]);
  });

  it("主标签前置时整组一起前置；组内从标签的前置项禁用", async () => {
    const { unmount } = render(<Menu tabId="s1" />);
    expect(screen.getByRole("menuitem", { name: "前置标签页" })).toBeDisabled();
    unmount();

    render(<Menu tabId="m" />);
    await userEvent.click(screen.getByRole("menuitem", { name: "前置标签页" }));
    expect(useChatStore.getState().openTabIds).toEqual(["m", "s1", "a", "b"]);
    expect(useChatStore.getState().pinnedTabIds).toEqual(["m"]);
  });
});

describe("前置标志", () => {
  it("显示 muted 色的 Pin 图标，尺寸取常量，aria 为「已前置」", () => {
    render(
      <PinnedTabMark>
        <span data-testid="mode-icon" />
      </PinnedTabMark>,
    );
    const icon = screen.getByRole("img", { name: "已前置" });
    expect(icon).toHaveAttribute("data-testid", "conversation-tab-pinned");
    expect(icon).toHaveClass("text-fg-muted");
    expect(icon).not.toHaveClass("opacity-0");
    expect(icon).toHaveAttribute("width", String(PINNED_TAB_ICON_SIZE));
    expect(within(icon).getByText("已前置")).toBeInTheDocument();
    expect(screen.getByTestId("mode-icon")).toBeInTheDocument();
  });
});
