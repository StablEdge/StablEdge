// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queuedMessagesFor, useQueuedMessageStore } from "./queuedMessageStore";
import { PERSIST_KEY } from "../platform/storage";

const THREAD = "thread-1";

function contents() {
  return queuedMessagesFor(useQueuedMessageStore.getState(), THREAD).map(
    (item) => item.options.content,
  );
}

function idOf(content: string) {
  const item = queuedMessagesFor(useQueuedMessageStore.getState(), THREAD).find(
    (entry) => entry.options.content === content,
  );
  if (!item) throw new Error(`missing ${content}`);
  return item.id;
}

beforeEach(() => {
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  const { enqueue } = useQueuedMessageStore.getState();
  for (const content of ["a", "b", "c"]) enqueue(THREAD, { content });
});

describe("queuedMessageStore 排序 / 编辑 / 清空", () => {
  it("move 把一条挪到目标下标，其余保持相对顺序", () => {
    useQueuedMessageStore.getState().move(THREAD, idOf("a"), 2);
    expect(contents()).toEqual(["b", "c", "a"]);
    useQueuedMessageStore.getState().move(THREAD, idOf("a"), 0);
    expect(contents()).toEqual(["a", "b", "c"]);
  });

  it("move 越界的下标收进合法范围，未知 id 不改动", () => {
    useQueuedMessageStore.getState().move(THREAD, idOf("b"), 99);
    expect(contents()).toEqual(["a", "c", "b"]);
    const before = useQueuedMessageStore.getState().queueByThread;
    useQueuedMessageStore.getState().move(THREAD, "nope", 0);
    expect(useQueuedMessageStore.getState().queueByThread).toBe(before);
  });

  it("updateOptions 整体替换结构化字段，并丢掉过期的 displayContent", () => {
    const id = idOf("b");
    useQueuedMessageStore.setState((state) => ({
      queueByThread: {
        [THREAD]: state.queueByThread[THREAD].map((item) =>
          item.id === id ? { ...item, options: { ...item.options, displayContent: "old" } } : item,
        ),
      },
    }));
    useQueuedMessageStore.getState().updateOptions(THREAD, id, {
      content: "b2",
      explicitSkills: ["pdf"],
      imageAttachments: undefined,
    });
    const item = queuedMessagesFor(useQueuedMessageStore.getState(), THREAD)[1];
    expect(item.id).toBe(id);
    expect(item.options).toMatchObject({ content: "b2", explicitSkills: ["pdf"] });
    expect(item.options.displayContent).toBeUndefined();
  });

  it("clear 只清当前对话", () => {
    useQueuedMessageStore.getState().enqueue("other", { content: "x" });
    useQueuedMessageStore.getState().clear(THREAD);
    expect(contents()).toEqual([]);
    expect(queuedMessagesFor(useQueuedMessageStore.getState(), "other")).toHaveLength(1);
  });

  it("变更同步落盘，rehydrate 保留顺序与结构化参数并暂停", async () => {
    const bId = idOf("b");
    useQueuedMessageStore.getState().updateOptions(THREAD, bId, {
      explicitSkills: ["pdf"],
    });
    useQueuedMessageStore.getState().move(THREAD, idOf("a"), 2);
    useQueuedMessageStore.getState().enqueue("other", { content: "other thread" });
    const raw = localStorage.getItem(PERSIST_KEY.QUEUED_MESSAGES_V1);
    if (!raw) throw new Error("queue was not persisted");

    useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
    localStorage.setItem(PERSIST_KEY.QUEUED_MESSAGES_V1, raw);
    await useQueuedMessageStore.persist.rehydrate();

    expect(contents()).toEqual(["b", "c", "a"]);
    const restored = queuedMessagesFor(useQueuedMessageStore.getState(), THREAD);
    expect(restored[0].id).toBe(bId);
    expect(restored[0].options).toMatchObject({
      content: "b",
      explicitSkills: ["pdf"],
    });
    expect(
      queuedMessagesFor(useQueuedMessageStore.getState(), "other").map(
        (item) => item.options.content,
      ),
    ).toEqual(["other thread"]);
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
    expect(useQueuedMessageStore.getState().pausedByThread.other).toBe(true);
  });

  it("取出和清空后同步删除持久化副本", () => {
    useQueuedMessageStore.getState().take(THREAD);
    let stored = JSON.parse(localStorage.getItem(PERSIST_KEY.QUEUED_MESSAGES_V1) ?? "{}");
    expect(
      stored.state.queueByThread[THREAD].map(
        (item: { options: { content: string } }) => item.options.content,
      ),
    ).toEqual(["b", "c"]);

    useQueuedMessageStore.getState().clear(THREAD);
    stored = JSON.parse(localStorage.getItem(PERSIST_KEY.QUEUED_MESSAGES_V1) ?? "{}");
    expect(stored.state.queueByThread[THREAD]).toBeUndefined();
  });

  it("存储写失败时不阻断当次内存排队", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    try {
      expect(() =>
        useQueuedMessageStore.getState().enqueue(THREAD, { content: "d" }),
      ).not.toThrow();
      expect(contents()).toEqual(["a", "b", "c", "d"]);
    } finally {
      setItem.mockRestore();
    }
  });

  it("水合时跳过损坏条目，保留同对话的有效消息", async () => {
    localStorage.setItem(
      PERSIST_KEY.QUEUED_MESSAGES_V1,
      JSON.stringify({
        state: {
          queueByThread: {
            [THREAD]: [
              {
                id: "valid",
                options: {
                  content: "保留我",
                  pluginBindings: [{ instance_id: "stale" }],
                  onUserSegmentSaved: "runtime-only",
                },
              },
              { id: "invalid", options: { content: 1 } },
              null,
            ],
          },
        },
        version: 1,
      }),
    );
    await useQueuedMessageStore.persist.rehydrate();
    expect(contents()).toEqual(["保留我"]);
    const [restored] = queuedMessagesFor(useQueuedMessageStore.getState(), THREAD);
    expect(restored.options).not.toHaveProperty("pluginBindings");
    expect(restored.options).not.toHaveProperty("onUserSegmentSaved");
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
  });
});
