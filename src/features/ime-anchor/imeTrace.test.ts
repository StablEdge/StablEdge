import { beforeEach, describe, expect, it, vi } from "vitest";

const hostTrace = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({ logger: { hostTrace } }));

import { FRONTEND_LOG_LEVEL } from "../../platform/frontendLogConstants";
import { IME_ANCHOR_LOG_PREFIX, IME_ANCHOR_TRACE_AT_INFO } from "./constants";
import { formatImeTrace, imeTrace, imeTraceLevel } from "./imeTrace";

beforeEach(() => {
  hostTrace.mockClear();
});

describe("imeTrace", () => {
  // 不断言开关本身的取值：internal 构建会把它翻成 true。
  it("级别开关：true 走 info，false 走 debug；不传按常量", () => {
    expect(imeTraceLevel(true)).toBe(FRONTEND_LOG_LEVEL.INFO);
    expect(imeTraceLevel(false)).toBe(FRONTEND_LOG_LEVEL.DEBUG);
    expect(imeTraceLevel()).toBe(imeTraceLevel(IME_ANCHOR_TRACE_AT_INFO));
  });

  it("按 `前缀 事件 k=v` 拼接，毫秒取整，null / 布尔原样写出", () => {
    expect(
      formatImeTrace("reanchored", { outcome: "refocused", gapMs: 33.6, keyInGap: null, ok: true }),
    ).toBe(`${IME_ANCHOR_LOG_PREFIX} reanchored outcome=refocused gapMs=34 keyInGap=null ok=true`);
    expect(formatImeTrace("page focus")).toBe(`${IME_ANCHOR_LOG_PREFIX} page focus`);
  });

  it("经 logger.hostTrace 送进宿主日志", () => {
    imeTrace("reanchor start", { latencyMs: 16.2 });
    expect(hostTrace).toHaveBeenCalledWith(
      imeTraceLevel(),
      `${IME_ANCHOR_LOG_PREFIX} reanchor start latencyMs=16`,
    );
  });
});
