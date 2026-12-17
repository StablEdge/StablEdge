/** Q278：对方那边已不存在（本机 gone）时，详情右栏与消息卡都说「这条任务在对方那边已不存在」。 */
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { installAccountScopeToken, resetAccountScopeForTest } =
  await import("../../../platform/accountScope");
const { TaskGoneFallback } = await import("./TaskGoneFallback");
const { TaskGoneNotice } = await import("./TaskStatusParts");
const { ASSIGNEE_KEY, ASSIGNEE_TEST_ID, COLLEAGUE_TASK_STATUS } =
  await import("./taskActionConstants");

const FALLBACK = "fallback-not-found";

beforeEach(() => {
  invokeCmd.mockReset();
  resetAccountScopeForTest();
  installAccountScopeToken("scope-1" as never);
});

describe("TaskGoneNotice", () => {
  it("只在 gone 时显示", () => {
    const { rerender } = render(<TaskGoneNotice status={COLLEAGUE_TASK_STATUS.accepted} />);
    expect(screen.queryByTestId(ASSIGNEE_TEST_ID.gone)).toBeNull();
    rerender(<TaskGoneNotice status={COLLEAGUE_TASK_STATUS.gone} />);
    expect(screen.getByTestId(ASSIGNEE_TEST_ID.gone).textContent).toBe(ASSIGNEE_KEY.gone);
  });
});

describe("TaskGoneFallback", () => {
  it("本机有映射：显示「对方那边已不存在」", async () => {
    invokeCmd.mockResolvedValue({ issue: { id: "iss-1" }, task: null });
    render(<TaskGoneFallback shareUuid="share-1" fallback={<p>{FALLBACK}</p>} />);
    await waitFor(() => expect(screen.getByTestId(ASSIGNEE_TEST_ID.gone)).toBeTruthy());
    expect(screen.queryByText(FALLBACK)).toBeNull();
  });

  it("本机没有映射或查询失败：照旧显示通用文案", async () => {
    invokeCmd.mockResolvedValue({ issue: null, task: null });
    const { unmount } = render(
      <TaskGoneFallback shareUuid="share-1" fallback={<p>{FALLBACK}</p>} />,
    );
    await waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    expect(screen.getByText(FALLBACK)).toBeTruthy();
    unmount();
    invokeCmd.mockRejectedValue(new Error("boom"));
    render(<TaskGoneFallback shareUuid="share-2" fallback={<p>{FALLBACK}</p>} />);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(2));
    expect(screen.getByText(FALLBACK)).toBeTruthy();
  });
});
