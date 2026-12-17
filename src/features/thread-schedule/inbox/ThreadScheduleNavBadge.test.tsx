import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { UNREAD_BADGE_PLACEMENT } from "../../../shared/ui/unreadBadgeConstants";
import { makeRun, makeTask, ms } from "../../task/schedule/__fixtures__/workflowFixtures";
import { ackWorkflowItem } from "../../task/schedule/workflowCenterActions";
import { buildWorkflowCenterItems } from "../../task/schedule/workflowCenterItems";
import { useWorkflowScheduleSeenStore } from "../../task/schedule/workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "../../task/schedule/workflowScheduleStore";
import { TASK_NAV_ID } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import { ThreadScheduleNavBadge } from "./ThreadScheduleNavBadge";

function badgeOf(text: string): HTMLElement | null {
  return screen.getByText(text).closest<HTMLElement>("[data-unread-badge]");
}

describe("ThreadScheduleNavBadge", () => {
  beforeEach(() => {
    useScheduleInboxStore.getState().reset();
    useWorkflowScheduleStore.setState({ tasks: [], runsByTask: {}, runDetails: {} });
    useWorkflowScheduleSeenStore.setState({ seenAt: {}, ackedRuns: {} });
  });

  it("只在任务中心那一行显示未读总数，并随 store 更新", () => {
    useScheduleInboxStore.setState({ unreadTotal: 3 });
    const { container, rerender } = render(<ThreadScheduleNavBadge navId={TASK_NAV_ID} expanded />);
    expect(badgeOf("3")).toHaveClass(UNREAD_BADGE_PLACEMENT.INLINE);

    act(() => useScheduleInboxStore.setState({ unreadTotal: 120 }));
    expect(screen.getByText("99+")).toBeInTheDocument();

    rerender(<ThreadScheduleNavBadge navId={TASK_NAV_ID} expanded={false} />);
    for (const cls of UNREAD_BADGE_PLACEMENT.ICON.split(" ")) {
      expect(badgeOf("99+")).toHaveClass(cls);
    }

    rerender(<ThreadScheduleNavBadge navId="chat" expanded />);
    expect(container).toBeEmptyDOMElement();
  });

  it("加上定时工作流没看过的条目数；在消息中心「知道了」一条，这里跟着减", () => {
    useScheduleInboxStore.setState({ unreadTotal: 1 });
    const runs = [makeRun("ok", "a"), makeRun("bad", "a", { status: "failed" })];
    useWorkflowScheduleStore.setState({ tasks: [makeTask("a")], runsByTask: { a: runs } });
    useWorkflowScheduleSeenStore.setState({ seenAt: { a: ms(11, 11, 8, 0) } });
    render(<ThreadScheduleNavBadge navId={TASK_NAV_ID} expanded />);
    // 一条失败 + 一条 day，再加对话定时 1 条。
    expect(badgeOf("3")).not.toBeNull();

    const seen = useWorkflowScheduleSeenStore.getState();
    const { tasks, runsByTask, runDetails } = useWorkflowScheduleStore.getState();
    const [first] = buildWorkflowCenterItems({ tasks, runsByTask, runDetails, ...seen });
    act(() => ackWorkflowItem(first));
    expect(badgeOf("2")).not.toBeNull();
  });

  it("没有未读时不渲染", () => {
    const { container } = render(<ThreadScheduleNavBadge navId={TASK_NAV_ID} expanded />);
    expect(container).toBeEmptyDOMElement();
  });
});
