import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOutputRecentPage, AgentOutputRow } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { EMPTY_THREAD_VIEW } from "../../stores/artifactThreadView";
import { useChatStore } from "../../stores/chatStore";
import { ArtifactListPanel } from "./ArtifactListPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn() }));
vi.mock("./ArtifactRow", () => ({
  ArtifactRow: ({ row }: { row: AgentOutputRow }) => <div data-testid="artifact-row">{row.id}</div>,
}));
vi.mock("./ArtifactPanelSettings", () => ({ ArtifactPanelSettings: () => null }));
vi.mock("./ArtifactPanelWindowButtons", () => ({ ArtifactPanelWindowButtons: () => null }));

const HERE = "thread-here";
const OTHER = "thread-other";
const NOW_SECONDS = Math.floor(Date.now() / 1000);

function row(id: string, threadId: string, createdAt = NOW_SECONDS): AgentOutputRow {
  return {
    id,
    idempotency_key: id,
    workspace_uuid: null,
    thread_id: threadId,
    turn_id: "turn",
    stream_id: null,
    tool_call_id: id,
    file_name: `${id}.md`,
    stored_path: `D:/out/${id}.md`,
    file_size: 1,
    mime_type: "text/markdown",
    title: id,
    description: "",
    source: "generated",
    primary: true,
    created_at: createdAt,
  };
}

type RecentArgs = {
  cursor: AgentOutputRecentPage["next_cursor"];
  threadId: string | null;
  groupBoundaries: number[] | null;
};

/** 模拟宿主：全局第一页全是别的对话，本对话的 3 条只在按 thread 查时能拿到。 */
function mockHost(threadPages: AgentOutputRecentPage[]) {
  const globalPage: AgentOutputRecentPage = {
    items: [row("o1", OTHER), row("o2", OTHER, NOW_SECONDS - 1)],
    next_cursor: { created_at: 1, id: "o2" },
    total: 200,
    group_counts: [],
  };
  const pages = [...threadPages];
  vi.mocked(invokeCmd).mockImplementation(((cmd: string, args: RecentArgs) => {
    if (cmd !== CMD.AGENT_OUTPUT_LIST_RECENT) return Promise.reject(new Error(cmd));
    if (args.threadId) return Promise.resolve(pages.shift());
    return Promise.resolve(globalPage);
  }) as typeof invokeCmd);
}

function recentCalls(): RecentArgs[] {
  return vi
    .mocked(invokeCmd)
    .mock.calls.filter(([cmd]) => cmd === CMD.AGENT_OUTPUT_LIST_RECENT)
    .map((call) => (call as unknown as [string, RecentArgs])[1]);
}

function rowIds(): string[] {
  return screen.queryAllByTestId("artifact-row").map((node) => node.textContent ?? "");
}

describe("ArtifactListPanel「本对话」", () => {
  beforeEach(() => {
    vi.mocked(invokeCmd).mockReset();
    useChatStore.setState({ threads: [] });
    useArtifactOutputStore.setState({
      panelFilter: "all",
      pinned: false,
      unseenIds: [],
      items: [],
      nextCursor: null,
      loading: false,
      error: false,
      threadView: EMPTY_THREAD_VIEW,
    });
  });

  it("切到本对话直接按 thread 查第一页，分组计数用宿主的真实总数", async () => {
    mockHost([
      {
        items: [row("h1", HERE), row("h2", HERE, NOW_SECONDS - 1)],
        next_cursor: { created_at: 1, id: "h2" },
        total: 12,
        group_counts: [12, 0, 0, 0, 0],
      },
      { items: [row("h3", HERE, NOW_SECONDS - 2)], next_cursor: null, total: 12, group_counts: [] },
    ]);
    render(<ArtifactListPanel threadId={HERE} canDock docked />);
    await act(async () => {});
    expect(rowIds()).toEqual(["o1", "o2"]);

    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "filter.thread" }));
    });

    expect(rowIds()).toEqual(["h1", "h2"]);
    const heading = screen.getByRole("heading", { name: /group\.today/ });
    expect(within(heading).getByText("12")).toBeTruthy();
    const firstThreadCall = recentCalls().find((args) => args.threadId === HERE);
    expect(firstThreadCall?.cursor).toBeNull();
    expect(firstThreadCall?.groupBoundaries).toHaveLength(4);

    // 「加载更多」翻的是本对话的下一页，不是全局下一页。
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "panel.loadMore" }));
    });
    expect(rowIds()).toEqual(["h1", "h2", "h3"]);
    expect(recentCalls().at(-1)).toMatchObject({
      threadId: HERE,
      cursor: { created_at: 1, id: "h2" },
    });
    expect(screen.queryByRole("button", { name: "panel.loadMore" })).toBeNull();
    expect(useArtifactOutputStore.getState().nextCursor).toEqual({ created_at: 1, id: "o2" });
  });

  it("本对话没有更多时不显示加载更多；切回全部仍是全局列表", async () => {
    mockHost([
      { items: [row("h1", HERE)], next_cursor: null, total: 1, group_counts: [1, 0, 0, 0, 0] },
    ]);
    useArtifactOutputStore.setState({ panelFilter: "thread" });
    render(<ArtifactListPanel threadId={HERE} canDock docked />);
    await act(async () => {});

    expect(rowIds()).toEqual(["h1"]);
    expect(screen.queryByRole("button", { name: "panel.loadMore" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "filter.all" }));
    });
    expect(rowIds()).toEqual(["o1", "o2"]);
    expect(screen.getByRole("button", { name: "panel.loadMore" })).toBeTruthy();
    expect(recentCalls().filter((args) => !args.threadId)).toEqual([
      { cursor: null, limit: expect.any(Number), threadId: null, groupBoundaries: null },
    ]);
  });
});
