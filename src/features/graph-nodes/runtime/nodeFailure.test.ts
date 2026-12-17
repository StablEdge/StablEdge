import { describe, expect, it } from "vitest";
import {
  describeNodeError,
  formatNodeErrorFrame,
  readNodeErrorFrame,
  serverTimeoutOf,
} from "./nodeFailure";
import { NodeRuntimeTimeoutError } from "./nodeRuntime";

describe("readNodeErrorFrame / serverTimeoutOf", () => {
  it("带层级的超时码转成 NodeRuntimeTimeoutError，上限取 limit_ms", () => {
    const frame = readNodeErrorFrame({
      type: "error",
      code: "UPSTREAM_TIMEOUT",
      message: "upstream read timed out",
      elapsed_ms: 240_012,
      layer: "mh",
      limit_ms: 240_000,
    });
    expect(frame).toMatchObject({ layer: "mh", limitMs: 240_000, elapsedMs: 240_012 });
    const timeout = serverTimeoutOf(frame);
    expect(timeout).toBeInstanceOf(NodeRuntimeTimeoutError);
    expect(timeout).toMatchObject({ layer: "mh", limitMs: 240_000 });
    expect(formatNodeErrorFrame(frame)).toBe(
      "UPSTREAM_TIMEOUT · layer=mh · limit=240000ms · elapsed=240012ms · upstream read timed out",
    );
  });

  it("没写上限时用已运行时长；没写层级或不是超时码就不算超时", () => {
    const noLimit = readNodeErrorFrame({ code: "DAB_TIMEOUT", layer: "dab", elapsed_ms: 1000 });
    expect(serverTimeoutOf(noLimit)).toMatchObject({ layer: "dab", limitMs: 1000 });
    expect(serverTimeoutOf(readNodeErrorFrame({ code: "DAB_TIMEOUT" }))).toBeNull();
    expect(serverTimeoutOf(readNodeErrorFrame({ code: "QUOTA", layer: "dab" }))).toBeNull();
    // 不认识的层级不采信，防止服务端随便写的值冒充分层超时。
    expect(readNodeErrorFrame({ layer: "node" }).layer).toBeNull();
  });
});

describe("describeNodeError", () => {
  it("沿 cause 链写出每一层，带 code 与 HTTP 状态", () => {
    const root = Object.assign(new Error("Bad gateway"), { code: "MH_502", httpStatus: 502 });
    const wrapped = new Error("请求未能完成", { cause: root });
    expect(describeNodeError(wrapped)).toBe("请求未能完成 ← MH_502 HTTP 502: Bad gateway");
  });

  it("非 Error 与重复层都能处理", () => {
    expect(describeNodeError("plain")).toBe("plain");
    const same = new Error("x", { cause: new Error("x") });
    expect(describeNodeError(same)).toBe("x");
  });
});
