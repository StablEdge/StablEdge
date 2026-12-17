import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../entities/chat/types";
import type { ThreadSearchHit, WorkspaceInfo } from "../../generated/commands";
import { ALL_PROJECTS_FILTER_KEY, SEARCH_TIME_FILTER } from "./constants";
import { groupDefaultThreads, groupSearchedThreads } from "./searchGrouping";
import { SearchResultItem } from "./SearchResultItem";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => (key === "search.archivedTag" ? "已归档" : key) }),
}));

const FILTERS = { projectKey: ALL_PROJECTS_FILTER_KEY, timeFilter: SEARCH_TIME_FILTER.ALL };

const workspace = (uuid: string, archivedAt: string | null) =>
  ({
    uuid,
    path: `c:/${uuid}`,
    name: uuid,
    created_at: "2026-11-01T00:00:00.000Z",
    last_opened_at: "2026-11-01T00:00:00.000Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "available",
    archived_at: archivedAt,
  }) as WorkspaceInfo;

const WORKSPACES = [workspace("ws-live", null), workspace("ws-gone", "2026-11-25T00:00:00Z")];

const hit = (id: string, workspaceUuid: string | null, archivedAt: number | null) =>
  ({
    id,
    title: id,
    workspace_uuid: workspaceUuid,
    updated_at: 1_764_000_000_000,
    segment_id: null,
    snippet: null,
    archived_at: archivedAt,
  }) as unknown as ThreadSearchHit;

function archivedById(groups: ReturnType<typeof groupSearchedThreads>) {
  return Object.fromEntries(
    groups.flatMap((group) => group.items).map((item) => [item.threadId, item.archived]),
  );
}

describe("全局搜索「已归档」标签", () => {
  it("对话自己已归档、或所属项目已归档，都标已归档", () => {
    const groups = groupSearchedThreads(
      [hit("live", "ws-live", null), hit("own", "ws-live", 1), hit("byProject", "ws-gone", null)],
      WORKSPACES,
      FILTERS,
      1_764_000_000_000,
    );
    expect(archivedById(groups)).toEqual({ live: false, own: true, byProject: true });
  });

  it("默认列表（未输入）同样标", () => {
    const threads = [
      { id: "a", title: "a", createdAt: 1, updatedAt: 1_764_000_000_000, workspaceUuid: "ws-live" },
      {
        id: "b",
        title: "b",
        createdAt: 1,
        updatedAt: 1_764_000_000_000,
        workspaceUuid: null,
        archivedAt: 5,
      },
    ] as Thread[];
    const groups = groupDefaultThreads(threads, WORKSPACES, FILTERS, 1_764_000_000_000);
    expect(archivedById(groups)).toEqual({ a: false, b: true });
  });

  it("结果行只在已归档时画标签", () => {
    const item = { threadId: "x", title: "标题", updatedAt: 1_764_000_000_000 };
    const { rerender } = render(<SearchResultItem item={item} query="" onSelect={vi.fn()} />);
    expect(screen.queryByTestId("search-result-archived")).toBeNull();
    rerender(<SearchResultItem item={{ ...item, archived: true }} query="" onSelect={vi.fn()} />);
    expect(screen.getByTestId("search-result-archived").textContent).toBe("已归档");
  });
});
