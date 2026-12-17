import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ISSUE_REMINDER_LINK_PREFIX } from "../issues/constants";
import { useIssueDraftRequestStore } from "../issues/issueDraftRequestStore";
import { WITHDRAW_FAILED_REMINDER_ID_PREFIX } from "../../stores/chatActions/turnWithdrawal";
import {
  HIGH_HEAP_REMINDER_ID,
  showHighHeapReminder,
} from "../diagnostics/renderer-health/highHeapReminder";
import { UPDATE_REMINDER_ID } from "../updates/useUpdateCheckScheduler";
import { SYSTEM_REMINDER_STACK_TOP, SystemReminderHost } from "./SystemReminderHost";
import { useSystemReminderStore } from "./systemReminderStore";

const CONVERTIBLE = `${WITHDRAW_FAILED_REMINDER_ID_PREFIX}thread-1`;

describe("SystemReminderHost", () => {
  beforeEach(() => {
    useSystemReminderStore.getState().reset();
    useIssueDraftRequestStore.setState({ draft: null, seq: 0 });
  });

  it("starts below the pane tab bars instead of covering them (P-046)", () => {
    useSystemReminderStore
      .getState()
      .push({ id: UPDATE_REMINDER_ID, tone: "info", title: "有更新" });
    render(<SystemReminderHost />);
    const stack = screen.getByRole("complementary", { name: "System reminders" });
    expect(stack.className).not.toContain("top-12");
    // jsdom 的样式解析不认 calc 里嵌 var，这里只核常量；实际位置看改后截图。
    expect(SYSTEM_REMINDER_STACK_TOP).toMatch(/^calc\(2\.25rem \+ var\(--pane-header-height/);
  });

  it("offers turn-into-task only for whitelisted reminders", () => {
    useSystemReminderStore.getState().push({ id: CONVERTIBLE, tone: "warning", title: "撤回失败" });
    useSystemReminderStore
      .getState()
      .push({ id: UPDATE_REMINDER_ID, tone: "info", title: "有更新" });
    render(<SystemReminderHost />);
    expect(screen.getByTestId(`system-reminder-to-issue-${CONVERTIBLE}`)).toBeTruthy();
    expect(screen.queryByTestId(`system-reminder-to-issue-${UPDATE_REMINDER_ID}`)).toBeNull();
  });

  it("requests a prefilled draft without activating the reminder", () => {
    const action = vi.fn();
    useSystemReminderStore.getState().push({
      id: CONVERTIBLE,
      tone: "warning",
      title: "撤回失败",
      message: "请重试",
      action,
    });
    render(<SystemReminderHost />);
    fireEvent.click(screen.getByTestId(`system-reminder-to-issue-${CONVERTIBLE}`));
    expect(action).not.toHaveBeenCalled();
    expect(useIssueDraftRequestStore.getState().draft).toEqual({
      title: "撤回失败",
      description: "请重试",
      source: "system_reminder",
      links: [
        { kind: "reminder", value: `${ISSUE_REMINDER_LINK_PREFIX}${CONVERTIBLE}`, deleted: false },
      ],
    });
  });

  it("dismisses every reminder from its close button without running the action (P-041)", () => {
    const reload = vi.fn();
    showHighHeapReminder({ usedBytes: 3.3 * 1024 ** 3, limitBytes: 4 * 1024 ** 3 }, reload);
    const action = vi.fn();
    useSystemReminderStore
      .getState()
      .push({ id: UPDATE_REMINDER_ID, tone: "info", title: "有更新", action });
    render(<SystemReminderHost />);
    fireEvent.click(screen.getByTestId(`system-reminder-dismiss-${HIGH_HEAP_REMINDER_ID}`));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByTestId(`system-reminder-${HIGH_HEAP_REMINDER_ID}`)).toBeNull();
    const close = screen.getByTestId(`system-reminder-dismiss-${UPDATE_REMINDER_ID}`);
    expect(close.getAttribute("aria-label")).toBeTruthy();
    fireEvent.click(close);
    expect(action).not.toHaveBeenCalled();
    expect(useSystemReminderStore.getState().reminders).toEqual([]);
  });

  it("still activates the reminder when its body is clicked", () => {
    const action = vi.fn();
    useSystemReminderStore
      .getState()
      .push({ id: CONVERTIBLE, tone: "warning", title: "x", action });
    render(<SystemReminderHost />);
    fireEvent.click(screen.getByTestId(`system-reminder-${CONVERTIBLE}`));
    expect(action).toHaveBeenCalledTimes(1);
  });
});
