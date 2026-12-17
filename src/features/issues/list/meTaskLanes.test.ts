/**
 * StablEdge Me 的待办页没有「待接受」组和「我派出去的」页签（用户 12-14 定）：视图只剩总览和已完成，
 * 总览的组和看板的列都没有待接入，总览计数不算待接入和派任务，空态卡片不放蓝色「新建任务」。
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/buildFlavor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/buildFlavor")>();
  return { ...actual, BUILD_CAPS: { ...actual.BUILD_CAPS, UB_SERVICES: false } };
});

const {
  ALWAYS_SHOWN_GROUPS,
  EMPTY_STATE_CREATE,
  INTAKE_GROUP,
  ISSUE_LIST_VIEWS,
  NEEDS_ME_LIST_GROUPS,
  VIEW_GROUPS,
  normalizeIssueListView,
} = await import("./constants");
const { viewCounts } = await import("./groupRows");
const { VIEW_COLUMNS } = await import("../board/boardLogic");

describe("Me 形态的待办页", () => {
  it("只有总览和已完成两个视图，总览里没有待接受组，也不常驻", () => {
    expect(ISSUE_LIST_VIEWS).toEqual(["overview", "done"]);
    expect(VIEW_GROUPS.overview).not.toContain(INTAKE_GROUP);
    expect(NEEDS_ME_LIST_GROUPS).not.toContain(INTAKE_GROUP);
    expect(ALWAYS_SHOWN_GROUPS.overview).toEqual([]);
    expect(VIEW_COLUMNS.overview).not.toContain("intake");
    expect(EMPTY_STATE_CREATE).toBe(false);
  });

  it("收到「我派出去的」视图（团队版的请求、老数据）时回落到总览", () => {
    expect(normalizeIssueListView("sent")).toBe("overview");
    expect(normalizeIssueListView("done")).toBe("done");
  });

  it("总览计数不算待接入和派任务", () => {
    const offer = { kind: "offer", groupKey: INTAKE_GROUP } as unknown as Parameters<
      typeof viewCounts
    >[0][number];
    expect(viewCounts([offer], 3).overview).toBe(0);
  });
});
