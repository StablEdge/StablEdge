// @vitest-environment jsdom
/**
 * Q486：插话中的项已交给 sidecar——`beginEdit` 忽略它，用户 `clear` 保留它，
 * 只有内部的 `clearAll` 连同插话标记一起清掉。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { queuedMessagesFor, useQueuedMessageStore } from "./queuedMessageStore";

const THREAD = "thread-1";

const store = () => useQueuedMessageStore.getState();
const contents = () => queuedMessagesFor(store(), THREAD).map((item) => item.options.content);

function idOf(content: string) {
  const item = queuedMessagesFor(store(), THREAD).find((e) => e.options.content === content);
  if (!item) throw new Error(`missing ${content}`);
  return item.id;
}

beforeEach(() => {
  localStorage.clear();
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  for (const content of ["a", "steer", "c"]) store().enqueue(THREAD, { content });
  store().setSteering(THREAD, idOf("steer"), true);
});

describe("queuedMessageStore 插话中锁定", () => {
  it("beginEdit 对插话中的项不生效，对普通项照常", () => {
    store().beginEdit(THREAD, idOf("steer"));
    expect(store().editingByThread[THREAD]).toBeUndefined();

    store().beginEdit(THREAD, idOf("a"));
    expect(store().editingByThread[THREAD]).toBe(idOf("a"));
  });

  it("clear 保留插话中的项与其标记，清掉其它项、编辑态与恢复闩锁", () => {
    const steerId = idOf("steer");
    useQueuedMessageStore.setState({ restoredByThread: { [THREAD]: true } });
    store().beginEdit(THREAD, idOf("c"));

    store().clear(THREAD);

    expect(contents()).toEqual(["steer"]);
    expect(store().steeringByThread[THREAD]).toEqual({ [steerId]: true });
    expect(store().editingByThread[THREAD]).toBeUndefined();
    expect(store().restoredByThread[THREAD]).toBe(false);
    // 再清一次不动插话项。
    store().clear(THREAD);
    expect(contents()).toEqual(["steer"]);
  });

  it("clearAll 连同插话项与标记全清", () => {
    store().clearAll(THREAD);
    expect(contents()).toEqual([]);
    expect(store().steeringByThread[THREAD]).toEqual({});
  });
});
