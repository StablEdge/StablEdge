/**
 * Q272③a：接收方本机「开始做 / 撤回开始」与「处理中」。按钮只在 accepted / returned 出现，submitted 不出；
 * 表格状态列、详情标题旁的状态、消息卡都按同一个判断显示「处理中」；没有 startedAt 时一切照旧。
 * 旧的详情右栏（ColleagueTaskPanel）已由 v13 详情操作区取代，这里按操作区的接法渲染。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { CMD } = await import("../../../platform/commands");
const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { issueRecord } = await import("../issueTestFixtures");
const { StartToggle } = await import("./StartToggle");
const { TaskAssigneeActions } = await import("./TaskAssigneeActions");
const { DetailHeadline } = await import("../detail/DetailHeadline");
const { DETAIL_TEST_ID } = await import("../detail/detailConstants");
const { rowStatusView } = await import("../list/rowColumns");
const { isColleagueInProgress, isLocalOpen } = await import("./inProgress");
const { colleagueInfoOf } = await import("./kindGuards");
const { useAssigneeTaskAction } = await import("./useAssigneeTaskAction");
const { ASSIGNEE_KEY, ASSIGNEE_TEST_ID, COLLEAGUE_IN_PROGRESS } =
  await import("./taskActionConstants");

const SHARE = "share-1";
const SCOPE = "scope-1";
const STARTED = 1_700_000_000_000;
const IN_PROGRESS_KEY = `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_IN_PROGRESS}`;

function assigned(status: string, startedAt: number | null | undefined, role = "assignee") {
  return {
    ...issueRecord({ id: "iss-9", assigneeKind: "self" }),
    colleague: {
      shareUuid: SHARE,
      requestId: "req-1",
      role,
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      ...(startedAt === undefined ? {} : { startedAt }),
    },
  } as ReturnType<typeof issueRecord>;
}

type Issue = ReturnType<typeof issueRecord>;

/** 和详情（detail/DetailHeadline + DetailActionBar）一样的接法：标题旁的状态 + 本机开始按钮。 */
function DetailStartArea({ issue }: { issue: Issue }) {
  const action = useAssigneeTaskAction(SHARE, () => undefined);
  const info = colleagueInfoOf(issue);
  return (
    <>
      <DetailHeadline issue={issue} now={STARTED} />
      {info && (
        <StartToggle
          status={info.status}
          startedAt={info.startedAt}
          localOpen={isLocalOpen(issue)}
          action={action}
        />
      )}
    </>
  );
}

function headlineStatus() {
  return screen.getByTestId(DETAIL_TEST_ID.status);
}

function sent(action: string) {
  return [
    CMD.ISSUE_COLLEAGUE_TASK_ACTION,
    { input: { shareUuid: SHARE, action, text: null }, scopeToken: SCOPE },
  ];
}

beforeEach(() => {
  invokeCmd.mockReset();
  resetAccountScopeForTest();
  installAccountScopeToken(SCOPE as never);
});

describe("开始做 / 撤回开始", () => {
  it("accepted 未开始：显示「开始做」，点了只发本机动作 start", async () => {
    invokeCmd.mockResolvedValue({ issue: assigned("accepted", STARTED), task: null });
    render(<DetailStartArea issue={assigned("accepted", null)} />);
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.unstart)).toBeNull();
    fireEvent.click(screen.getByTestId(ASSIGNEE_TEST_ID.start));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...sent("start")));
  });

  it("已开始：状态是「处理中」，按钮换成「撤回开始」", async () => {
    invokeCmd.mockResolvedValue({ issue: assigned("returned", null), task: null });
    render(<DetailStartArea issue={assigned("returned", STARTED)} />);
    expect(headlineStatus()).toHaveTextContent(IN_PROGRESS_KEY);
    fireEvent.click(screen.getByTestId(ASSIGNEE_TEST_ID.unstart));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(...sent("unstart")));
  });

  it("本机任务已关掉：不出「开始做」，残留的 startedAt 也不算处理中", () => {
    const closed = { ...assigned("accepted", STARTED), phase: "ended" } as ReturnType<
      typeof issueRecord
    >;
    expect(isColleagueInProgress(closed)).toBe(false);
    render(<DetailStartArea issue={{ ...assigned("accepted", null), phase: "ended" }} />);
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.start)).toBeNull();
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.unstart)).toBeNull();
    expect(headlineStatus()).not.toHaveTextContent(IN_PROGRESS_KEY);
  });

  it("消息卡：映射到的本机任务已关掉时不显示处理中", async () => {
    invokeCmd.mockResolvedValue({
      issue: { ...assigned("accepted", STARTED), phase: "ended" },
      task: null,
    });
    render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId(ASSIGNEE_TEST_ID.status)).toHaveAttribute(
        "data-status",
        "accepted",
      ),
    );
  });

  it("submitted 不显示开始按钮，残留的 startedAt 也不算处理中", () => {
    const issue = assigned("submitted", STARTED);
    expect(isColleagueInProgress(issue)).toBe(false);
    render(<DetailStartArea issue={issue} />);
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.start)).toBeNull();
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.unstart)).toBeNull();
    expect(headlineStatus()).not.toHaveTextContent(IN_PROGRESS_KEY);
  });
});

describe("处理中：各处同一个判断", () => {
  it("表格状态列与详情标题旁的状态显示处理中", () => {
    const issue = assigned("accepted", STARTED);
    expect(isColleagueInProgress(issue)).toBe(true);
    expect(rowStatusView({ kind: "issue", issue } as never).labelKey).toBe(IN_PROGRESS_KEY);
    render(<DetailHeadline issue={issue} now={STARTED} />);
    expect(screen.getByTestId(DETAIL_TEST_ID.status)).toHaveTextContent(IN_PROGRESS_KEY);
  });

  it("消息卡按本机映射的 startedAt 显示处理中", async () => {
    invokeCmd.mockResolvedValue({ issue: assigned("accepted", STARTED), task: null });
    render(<TaskAssigneeActions shareUuid={SHARE} status="accepted" mine={false} />);
    await waitFor(() =>
      expect(screen.getByTestId(ASSIGNEE_TEST_ID.status)).toHaveAttribute(
        "data-status",
        COLLEAGUE_IN_PROGRESS,
      ),
    );
  });

  it("没有 startedAt（旧宿主）或我是派出方：行为不变", () => {
    for (const issue of [
      assigned("accepted", undefined),
      assigned("accepted", STARTED, "assigner"),
    ]) {
      expect(isColleagueInProgress(issue)).toBe(false);
      expect(rowStatusView({ kind: "issue", issue } as never).labelKey).toBe(
        `issues.status.${issue.status}`,
      );
    }
  });
});
