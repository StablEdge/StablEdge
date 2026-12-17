import { beforeEach, describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import {
  resetWakeRecordCacheForTests,
  wakeRecordCountersForTests,
  wakeRecordSeen,
} from "./sleepWakeRecordCache";

const THREAD = "thread-1";
const USER_EVERY = 10;
const wakeText = (workerId: string) =>
  `[Background task results]\n\n### sleep "原因" · done · took 5:00\nworker_id: ${workerId}\n\nbody`;

function segment(index: number, content = `段 ${index}`, role?: ChatSegment["role"]): ChatSegment {
  return {
    id: `s${index}`,
    threadId: THREAD,
    turnId: `t${index}`,
    seqNo: index,
    createdAt: 0,
    role: role ?? (index % USER_EVERY === 0 ? "user" : "assistant"),
    segType: "user",
    content,
  };
}

const range = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => segment(from + i));

beforeEach(() => {
  resetWakeRecordCacheForTests();
});

describe("sleep 唤醒记录增量查找", () => {
  it("同一数组被多卡多次查询：每个用户段只解析一次", () => {
    const segments = [...range(100), segment(100, wakeText("w1"), "user")];
    for (let round = 0; round < 3; round += 1) {
      expect(wakeRecordSeen(THREAD, segments, "w1")).toBe(true);
      expect(wakeRecordSeen(THREAD, segments, "w2")).toBe(false);
    }
    const userSegments = segments.filter((seg) => seg.role === "user").length;
    expect(wakeRecordCountersForTests()).toEqual({
      visited: segments.length,
      parsed: userSegments,
    });
  });

  it("末尾追加（新数组引用）：旧段不再处理也不再解析，只看新增段", () => {
    const base = range(100);
    wakeRecordSeen(THREAD, base, "w1");
    const before = wakeRecordCountersForTests();
    const appended = [...base, segment(100, wakeText("w1"), "user")];
    expect(wakeRecordSeen(THREAD, appended, "w1")).toBe(true);
    const after = wakeRecordCountersForTests();
    expect(after.visited - before.visited).toBe(1);
    expect(after.parsed - before.parsed).toBe(1);
  });

  it("最后一段原位替换（同 id 新对象）：只重看这一段", () => {
    const base = range(50);
    wakeRecordSeen(THREAD, base, "w1");
    const before = wakeRecordCountersForTests().visited;
    const swapped = [...base.slice(0, -1), segment(49, wakeText("w1"), "user")];
    expect(wakeRecordSeen(THREAD, swapped, "w1")).toBe(true);
    expect(wakeRecordCountersForTests().visited - before).toBe(1);
  });

  it("整体替换（段数变少、首段不同）：重建集合，旧段走段缓存不重新解析", () => {
    const withWake = [...range(20), segment(20, wakeText("w1"), "user")];
    expect(wakeRecordSeen(THREAD, withWake, "w1")).toBe(true);
    const parsed = wakeRecordCountersForTests().parsed;
    expect(wakeRecordSeen(THREAD, withWake.slice(0, 20), "w1")).toBe(false);
    expect(wakeRecordCountersForTests().parsed).toBe(parsed);
    expect(wakeRecordSeen(THREAD, range(5, 1000), "w1")).toBe(false);
  });

  it("整行匹配 worker_id，不误认前缀相同的 id；助手段与首行不算", () => {
    const segments = [
      segment(0, wakeText("w10"), "user"),
      segment(1, wakeText("w2"), "assistant"),
      segment(2, "worker_id: w3", "user"),
    ];
    expect(wakeRecordSeen(THREAD, segments, "w1")).toBe(false);
    expect(wakeRecordSeen(THREAD, segments, "w10")).toBe(true);
    expect(wakeRecordSeen(THREAD, segments, "w2")).toBe(false);
    expect(wakeRecordSeen(THREAD, segments, "w3")).toBe(false);
    expect(wakeRecordSeen(THREAD, undefined, "w10")).toBe(false);
  });
});
