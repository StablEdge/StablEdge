import { afterEach, describe, expect, it, vi } from "vitest";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import { HIGH_HEAP_REMINDER_ID, showHighHeapReminder } from "./highHeapReminder";

const GB = 1024 * 1024 * 1024;

afterEach(() => {
  useSystemReminderStore.getState().reset();
});

describe("showHighHeapReminder", () => {
  it("推一条常驻的警告提醒，点了才重新加载；重复推送不叠加", async () => {
    const reload = vi.fn();
    showHighHeapReminder({ usedBytes: 3.3 * GB, limitBytes: 4 * GB }, reload);
    showHighHeapReminder({ usedBytes: 3.4 * GB, limitBytes: 4 * GB }, reload);
    const reminders = useSystemReminderStore.getState().reminders;
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ id: HIGH_HEAP_REMINDER_ID, tone: "warning" });
    expect(reminders[0].autoDismissMs).toBeUndefined();
    expect(reload).not.toHaveBeenCalled();
    await useSystemReminderStore.getState().activate(HIGH_HEAP_REMINDER_ID);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
