import { afterEach, describe, expect, it, vi } from "vitest";
import { finishStreamStats, noteStreamEvent } from "./streamStats";

vi.mock("../../platform/log", () => ({ logger: { info: vi.fn() } }));

describe("streamStats", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("按正文帧统计条数、字符数与帧间隔分位，非正文帧只计入起点", () => {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);

    noteStreamEvent("s1", "t1", undefined);
    clock = 1300;
    noteStreamEvent("s1", "t1", "ab");
    for (const gap of [10, 20, 30, 40, 400]) {
      clock += gap;
      noteStreamEvent("s1", "t1", "c");
    }
    clock += 100;
    const summary = finishStreamStats("s1");

    expect(summary).toMatchObject({
      threadId: "t1",
      firstTextMs: 300,
      textFrames: 6,
      textChars: 7,
      gapP50Ms: 30,
      gapP95Ms: 400,
      gapMaxMs: 400,
      durationMs: 900,
    });
    expect(finishStreamStats("s1")).toBeNull();
  });

  it("没有正文帧时首帧与分位为空", () => {
    noteStreamEvent("s2", "t2", undefined);
    expect(finishStreamStats("s2")).toMatchObject({
      textFrames: 0,
      firstTextMs: null,
      gapP50Ms: null,
    });
  });
});
