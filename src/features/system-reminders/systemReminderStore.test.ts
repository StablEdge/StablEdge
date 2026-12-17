import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn() },
}));

import { useSystemReminderStore } from "./systemReminderStore";

beforeEach(() => {
  useSystemReminderStore.getState().reset();
});

describe("systemReminderStore", () => {
  it("upsert 按 id 去重并按优先级排序", () => {
    const store = useSystemReminderStore.getState();
    store.upsert({ id: "model", tone: "info", title: "Model", priority: 1 });
    store.upsert({ id: "update", tone: "warning", title: "Update", priority: 100 });
    store.upsert({ id: "model", tone: "critical", title: "New model", priority: 2 });

    expect(useSystemReminderStore.getState().reminders.map((item) => item.id)).toEqual([
      "update",
      "model",
    ]);
    expect(useSystemReminderStore.getState().reminders[1].title).toBe("New model");
  });

  it("点击先执行业务动作，完成后关闭提醒", async () => {
    const action = vi.fn().mockResolvedValue(undefined);
    useSystemReminderStore.getState().push({
      id: "update",
      tone: "warning",
      title: "Update",
      action,
    });

    await useSystemReminderStore.getState().activate("update");

    expect(action).toHaveBeenCalledOnce();
    expect(useSystemReminderStore.getState().reminders).toEqual([]);
  });

  it("业务动作失败也关闭提醒，下次检查仍可重新发布", async () => {
    useSystemReminderStore.getState().push({
      id: "update",
      tone: "warning",
      title: "Update",
      action: () => {
        throw new Error("navigation");
      },
    });
    await useSystemReminderStore.getState().activate("update");
    expect(useSystemReminderStore.getState().reminders).toEqual([]);

    useSystemReminderStore.getState().upsert({
      id: "update",
      tone: "warning",
      title: "Update again",
    });
    expect(useSystemReminderStore.getState().reminders).toHaveLength(1);
  });

  describe("自动消失", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("到点自动关闭，没到点不动", () => {
      useSystemReminderStore
        .getState()
        .push({ id: "artifact", tone: "info", title: "产物", autoDismissMs: 20_000 });

      vi.advanceTimersByTime(19_999);
      expect(useSystemReminderStore.getState().reminders).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(useSystemReminderStore.getState().reminders).toEqual([]);
    });

    it("不带 autoDismissMs 的提醒常驻", () => {
      useSystemReminderStore.getState().push({ id: "update", tone: "warning", title: "Update" });

      vi.advanceTimersByTime(10 * 60_000);

      expect(useSystemReminderStore.getState().reminders).toHaveLength(1);
    });

    it("同 id 覆盖后倒计时从头开始", () => {
      const store = useSystemReminderStore.getState();
      store.upsert({ id: "artifact", tone: "info", title: "第一个", autoDismissMs: 20_000 });
      vi.advanceTimersByTime(15_000);
      store.upsert({ id: "artifact", tone: "info", title: "第二个", autoDismissMs: 20_000 });

      // 若沿用旧计时器，这里（累计 20s）就已经把刚刷新的提醒关掉了。
      vi.advanceTimersByTime(5_000);
      expect(useSystemReminderStore.getState().reminders[0]?.title).toBe("第二个");

      vi.advanceTimersByTime(15_000);
      expect(useSystemReminderStore.getState().reminders).toEqual([]);
    });

    it("手动点掉后计时器不再回来关闭同 id 的新提醒", async () => {
      const store = useSystemReminderStore.getState();
      store.push({ id: "artifact", tone: "info", title: "旧", autoDismissMs: 20_000 });
      await store.activate("artifact");

      store.push({ id: "artifact", tone: "info", title: "新" });
      vi.advanceTimersByTime(20_000);

      expect(useSystemReminderStore.getState().reminders).toHaveLength(1);
    });
  });
});
