import { afterEach, describe, expect, it, vi } from "vitest";
import type { RendererHeartbeat } from "../../../api/diagnostics";
import {
  createRendererHeartbeat,
  HIGH_HEAP_REARM_BYTES,
  HIGH_HEAP_WARN_BYTES,
  RENDERER_HEARTBEAT_MAX_STREAMS,
  type RendererHeartbeatDeps,
} from "./rendererHeartbeat";
import { describeLongFrame, LONG_FRAME_SOURCE_MAX_CHARS } from "./longFrameSource";
import {
  noteStreamEventRate,
  setStreamEventRateEnabled,
  takeStreamEventRates,
} from "./streamEventRate";

function makeDeps(overrides: Partial<RendererHeartbeatDeps> = {}) {
  const sent: RendererHeartbeat[] = [];
  let clock = 1_000;
  const deps: RendererHeartbeatDeps = {
    send: vi.fn(async (sample: RendererHeartbeat) => {
      sent.push(sample);
    }),
    now: () => clock,
    readHeap: () => ({ usedBytes: 300 * 1024 * 1024, limitBytes: 4096 * 1024 * 1024 }),
    countDomNodes: () => 1234,
    isVisible: () => true,
    ...overrides,
  };
  return {
    deps,
    sent,
    advance(ms: number) {
      clock += ms;
    },
  };
}

afterEach(() => {
  setStreamEventRateEnabled(false);
});

describe("streamEventRate", () => {
  it("不启用时不计数", () => {
    noteStreamEventRate("t1");
    setStreamEventRateEnabled(true);
    expect(takeStreamEventRates(8)).toEqual([]);
  });

  it("按事件数从多到少取前 N 路，取后清零", () => {
    setStreamEventRateEnabled(true);
    for (let i = 0; i < 3; i++) noteStreamEventRate("a");
    noteStreamEventRate("b");
    for (let i = 0; i < 5; i++) noteStreamEventRate("c");
    expect(takeStreamEventRates(2)).toEqual([
      { thread_id: "c", events: 5 },
      { thread_id: "a", events: 3 },
    ]);
    expect(takeStreamEventRates(8)).toEqual([]);
  });

  it("关掉时清空", () => {
    setStreamEventRateEnabled(true);
    noteStreamEventRate("a");
    setStreamEventRateEnabled(false);
    setStreamEventRateEnabled(true);
    expect(takeStreamEventRates(8)).toEqual([]);
  });
});

describe("createRendererHeartbeat", () => {
  it("第一次心跳带内存、DOM、可见性，间隔为 0", () => {
    const { deps, sent } = makeDeps();
    createRendererHeartbeat(deps).beat();
    expect(sent).toEqual([
      {
        heap_used_mb: 300,
        heap_limit_mb: 4096,
        dom_nodes: 1234,
        long_task_ms: 0,
        long_task_max_ms: 0,
        interval_ms: 0,
        long_task_top: null,
        visible: true,
        streams: [],
      },
    ]);
  });

  it("长任务按周期累计、取最长，发完清零；间隔取两次心跳之差", () => {
    const { deps, sent, advance } = makeDeps();
    const hb = createRendererHeartbeat(deps);
    hb.beat();
    hb.noteLongTask(120.4);
    hb.noteLongTask(80);
    hb.noteLongTask(-5);
    hb.noteLongTask(Number.NaN);
    advance(30_000);
    hb.beat();
    expect(sent[1]).toMatchObject({
      long_task_ms: 200,
      long_task_max_ms: 120,
      interval_ms: 30_000,
    });
    advance(30_000);
    hb.beat();
    expect(sent[2]).toMatchObject({ long_task_ms: 0, long_task_max_ms: 0 });
  });

  it("带上本周期每路流的事件数（最多 8 路）", () => {
    setStreamEventRateEnabled(true);
    for (let i = 0; i < 12; i++) {
      for (let j = 0; j <= i; j++) noteStreamEventRate(`t${i}`);
    }
    const { deps, sent } = makeDeps();
    createRendererHeartbeat(deps).beat();
    expect(sent[0].streams).toHaveLength(RENDERER_HEARTBEAT_MAX_STREAMS);
    expect(sent[0].streams[0]).toEqual({ thread_id: "t11", events: 12 });
  });

  it("读不到堆时为 null；隐藏页面 visible=false", () => {
    const { deps, sent } = makeDeps({ readHeap: () => null, isVisible: () => false });
    createRendererHeartbeat(deps).beat();
    expect(sent[0]).toMatchObject({ heap_used_mb: null, heap_limit_mb: null, visible: false });
  });

  it("只带本周期最长的一帧，发完清空", () => {
    const { deps, sent } = makeDeps();
    const hb = createRendererHeartbeat(deps);
    hb.noteLongFrame({ startTime: 0, duration: 120, scripts: [] });
    hb.noteLongFrame({ startTime: 500, duration: 24_010, scripts: [] });
    hb.noteLongFrame({ startTime: 900, duration: 300, scripts: [] });
    hb.beat();
    expect(sent[0].long_task_top).toBe("24010ms script=0ms layout=0ms");
    hb.beat();
    expect(sent[1].long_task_top).toBeNull();
  });

  it("发送失败不抛", async () => {
    const { deps } = makeDeps({ send: vi.fn(async () => Promise.reject(new Error("down"))) });
    expect(() => createRendererHeartbeat(deps).beat()).not.toThrow();
    await Promise.resolve();
  });
});

describe("describeLongFrame", () => {
  it("给出帧长、脚本合计、布局时长与开销最大的脚本入口（只留文件名）", () => {
    const text = describeLongFrame({
      startTime: 1_000,
      duration: 2_400,
      styleAndLayoutStart: 3_200,
      scripts: [
        {
          duration: 300,
          invoker: "DIV.onclick",
          invokerType: "event-listener",
          sourceURL: "tauri://localhost/assets/a.js",
          sourceFunctionName: "onClick",
          sourceCharPosition: 10,
        },
        {
          duration: 1_800,
          invoker: "TimerHandler:setTimeout",
          invokerType: "user-callback",
          sourceURL: "http://localhost:1430/src/stores/x.ts?t=1",
          sourceFunctionName: "flush",
          sourceCharPosition: 4521,
        },
        "garbage",
      ],
    });
    expect(text).toBe(
      "2400ms script=2100ms layout=200ms top=user-callback:TimerHandler:setTimeout flush@x.ts:4521 1800ms",
    );
  });

  it("没有脚本时只给帧长（多半是 GC 或布局），超长截断", () => {
    expect(describeLongFrame({ startTime: 0, duration: 24_010.6 })).toBe(
      "24011ms script=0ms layout=0ms",
    );
    const long = describeLongFrame({
      startTime: 0,
      duration: 60,
      scripts: [
        {
          duration: 60,
          invoker: "x".repeat(500),
          invokerType: "user-callback",
          sourceURL: "",
          sourceFunctionName: "",
          sourceCharPosition: -1,
        },
      ],
    });
    expect(long.length).toBe(LONG_FRAME_SOURCE_MAX_CHARS);
  });
});

describe("high heap reminder", () => {
  it("越过阈值只提示一次，回落到重新生效线以下后再越线才再提示", () => {
    let used = 1000 * 1024 * 1024;
    const onHighHeap = vi.fn();
    const { deps } = makeDeps({
      readHeap: () => ({ usedBytes: used, limitBytes: 4096 * 1024 * 1024 }),
      onHighHeap,
    });
    const hb = createRendererHeartbeat(deps);
    hb.beat();
    expect(onHighHeap).not.toHaveBeenCalled();
    used = HIGH_HEAP_WARN_BYTES;
    hb.beat();
    hb.beat();
    expect(onHighHeap).toHaveBeenCalledTimes(1);
    used = HIGH_HEAP_REARM_BYTES + 1;
    hb.beat();
    used = HIGH_HEAP_WARN_BYTES + 1;
    hb.beat();
    expect(onHighHeap).toHaveBeenCalledTimes(1);
    used = HIGH_HEAP_REARM_BYTES - 1;
    hb.beat();
    used = HIGH_HEAP_WARN_BYTES;
    hb.beat();
    expect(onHighHeap).toHaveBeenCalledTimes(2);
  });

  it("提示回调抛错时心跳照发", () => {
    const { deps, sent } = makeDeps({
      readHeap: () => ({ usedBytes: HIGH_HEAP_WARN_BYTES, limitBytes: 4096 * 1024 * 1024 }),
      onHighHeap: () => {
        throw new Error("boom");
      },
    });
    createRendererHeartbeat(deps).beat();
    expect(sent).toHaveLength(1);
  });

  it("读不到堆时不提示", () => {
    const onHighHeap = vi.fn();
    const { deps } = makeDeps({ readHeap: () => null, onHighHeap });
    createRendererHeartbeat(deps).beat();
    expect(onHighHeap).not.toHaveBeenCalled();
  });
});
