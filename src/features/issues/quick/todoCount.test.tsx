import { beforeEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { intakeItem, intakeListing, quietIntakeItem } from "../intake/intakeTestFixtures";
import { useIntakeStore } from "../intake/intakeStore";
import { makeQuestion } from "../../chat/master-slave/question/questionTestFixtures";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { UNREAD_BADGE_PLACEMENT, UNREAD_BADGE_TONE } from "../../../shared/ui/unreadBadgeConstants";
import { useIssuesStore } from "../issuesStore";
import { usePendingQuestionsStore } from "../questions/pendingQuestionsStore";
import { ISSUES_NAV_ID } from "./constants";
import { IssueNavBadge } from "./IssueNavBadge";
import { todoCount } from "./todoCount";

function seed(intakePending: number, inboxCount: number) {
  const items = Array.from({ length: intakePending }, (_, i) => intakeItem({ id: `in-${i}` }));
  useIntakeStore.setState({ listing: intakeListing(items) });
  useIssuesStore.setState({ inboxCount });
}

/**
 * 标题栏「待办」按钮已去掉（用户 11-15 定），件数改从侧栏「待办任务」角标上看：两者本来就是同一个
 * `useTodoCount`，下面各条用例测的口径不变。
 */
function renderTodoBadge() {
  return render(<IssueNavBadge navId={ISSUES_NAV_ID} expanded />);
}

function todoBadge(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-unread-badge].${UNREAD_BADGE_TONE.WARNING}`);
}

function navBadge(text: string): HTMLElement | null {
  return screen.getByText(text).closest<HTMLElement>("[data-unread-badge]");
}

describe("待办角标计数", () => {
  beforeEach(() => {
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
    useIssuesStore.setState(useIssuesStore.getInitialState(), true);
    usePendingQuestionsStore.setState(usePendingQuestionsStore.getInitialState(), true);
  });

  it("跨对话待答问题计入角标，等回答任务与它执行对话的问题只算一次", () => {
    const waiting = issueRecord({ id: "w", status: "awaiting_answer" });
    seed(0, 1);
    useIssuesStore.setState({ issues: [waiting] });
    renderTodoBadge();
    expect(todoBadge()?.textContent).toBe("1");
    const item = (id: string, thread: string) => ({
      question: makeQuestion({ id, source_thread_id: thread, master_thread_id: thread }),
      master_title: null,
      source_thread_title: null,
    });
    act(() =>
      usePendingQuestionsStore.setState({
        items: [item("q1", waiting.assigneeThreadId ?? ""), item("q2", "other")],
      }),
    );
    expect(todoBadge()?.textContent).toBe("2");
  });

  it("折叠的外部待接入（Q332）不进角标", () => {
    useIntakeStore.setState({
      listing: intakeListing([intakeItem(), quietIntakeItem(), quietIntakeItem({ id: "q2" })]),
    });
    useIssuesStore.setState({ inboxCount: 1 });
    renderTodoBadge();
    expect(todoBadge()?.textContent).toBe("2");
    act(() => useIntakeStore.setState({ listing: intakeListing([quietIntakeItem()]) }));
    expect(todoBadge()?.textContent).toBe("1");
  });

  it("件数 = 待接入 + 收件箱（needs_me 四类），负数按 0 算", () => {
    expect(todoCount(2, 3)).toBe(5);
    expect(todoCount(0, 0)).toBe(0);
    expect(todoCount(-1, 4)).toBe(4);
  });

  it("同事派来、已交回的任务（Q-161）：宿主计数已不含它，前端照宿主的数显示，不再自己减", () => {
    const agentRun = { assigneeKind: "agent", assigneeThreadId: "t-9" } as const;
    const handedBack = receivedIssue("submitted", null, {
      ...agentRun,
      id: "hb",
      status: "awaiting_review",
    });
    const toCheck = receivedIssue("accepted", null, {
      ...agentRun,
      id: "ck",
      status: "awaiting_review",
    });
    // 宿主只数「待检查」那一条。
    seed(0, 1);
    useIssuesStore.setState({ issues: [handedBack, toCheck] });
    renderTodoBadge();
    expect(todoBadge()?.textContent).toBe("1");
    act(() => useIssuesStore.setState({ inboxCount: 0, issues: [handedBack] }));
    expect(todoBadge()).toBeNull();
  });

  it("0 不显示，超过共用上限（UNREAD_BADGE_MAX）显示 99+", () => {
    seed(0, 0);
    renderTodoBadge();
    expect(todoBadge()).toBeNull();
    act(() => useIssuesStore.setState({ inboxCount: 99 }));
    expect(todoBadge()?.textContent).toBe("99");
    act(() => useIssuesStore.setState({ inboxCount: 100 }));
    expect(todoBadge()?.textContent).toBe("99+");
  });

  it("角标跟着两个 store 变化，黄色", () => {
    seed(1, 2);
    renderTodoBadge();
    expect(todoBadge()?.textContent).toBe("3");
    act(() => useIssuesStore.setState({ inboxCount: 0 }));
    expect(todoBadge()?.textContent).toBe("1");
    act(() => useIntakeStore.setState({ listing: intakeListing([]) }));
    expect(todoBadge()).toBeNull();
  });

  it("侧栏只在「待办任务」那一行出角标：展开放行尾，收起挂图标", () => {
    seed(0, 4);
    const { rerender } = render(<IssueNavBadge navId="chat" expanded />);
    expect(screen.queryByText("4")).toBeNull();
    rerender(<IssueNavBadge navId="issues" expanded />);
    expect(navBadge("4")).toHaveClass(UNREAD_BADGE_PLACEMENT.INLINE, UNREAD_BADGE_TONE.WARNING);
    rerender(<IssueNavBadge navId="issues" expanded={false} />);
    expect(navBadge("4")?.className).toContain(UNREAD_BADGE_PLACEMENT.ICON);
  });
});
