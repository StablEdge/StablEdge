/**
 * 脚本预览选区：只收会话源 + 当前 iframe 的 selection；rect 夹进 iframe 尺寸；清空 / 滚动 / 关闭时归 null。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIDGE_CHANNEL } from "./constants";
import { useBridgeSelection } from "./useBridgeSelection";

const ORIGIN = "http://127.0.0.1:40123";
const OTHER_ORIGIN = "http://127.0.0.1:1";
const FRAME_WIDTH = 300;
const FRAME_HEIGHT = 200;

let iframe: HTMLIFrameElement;

beforeEach(() => {
  iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  Object.defineProperty(iframe, "clientWidth", { configurable: true, value: FRAME_WIDTH });
  Object.defineProperty(iframe, "clientHeight", { configurable: true, value: FRAME_HEIGHT });
});

afterEach(() => {
  iframe.remove();
});

function send(
  data: Record<string, unknown>,
  origin = ORIGIN,
  source: Window | null = iframe.contentWindow,
) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { channel: BRIDGE_CHANNEL, ...data }, origin, source }),
    );
  });
}

function selection(extra: Record<string, unknown> = {}) {
  return {
    type: "selection",
    text: "hello",
    rect: { left: 10, top: 20, right: 60, bottom: 40 },
    anchorSelector: "#intro",
    scroll: { x: 5, y: 7 },
    ...extra,
  };
}

function setup(origin: string | null = ORIGIN, enabled = true) {
  const ref = { current: iframe };
  return renderHook(
    ({ o, on }: { o: string | null; on: boolean }) => useBridgeSelection(ref, o, on),
    { initialProps: { o: origin, on: enabled } },
  );
}

describe("useBridgeSelection", () => {
  it("returns the selection from the current frame", () => {
    const { result } = setup();
    expect(result.current).toBeNull();
    send(selection());
    expect(result.current).toEqual({
      text: "hello",
      rect: { left: 10, top: 20, right: 60, bottom: 40 },
      anchorSelector: "#intro",
      scroll: { x: 5, y: 7 },
    });
  });

  it("drops messages from another origin or another window", () => {
    const { result } = setup();
    send(selection(), OTHER_ORIGIN);
    expect(result.current).toBeNull();
    send(selection(), ORIGIN, window);
    expect(result.current).toBeNull();
  });

  it("gives a new object for every selection", () => {
    const { result } = setup();
    send(selection());
    const first = result.current;
    send(selection());
    expect(result.current).not.toBe(first);
    expect(result.current).toEqual(first);
  });

  it("clamps the rect into the iframe size", () => {
    const { result } = setup();
    send(selection({ rect: { left: -50, top: -10, right: 900, bottom: 700 } }));
    expect(result.current?.rect).toEqual({
      left: 0,
      top: 0,
      right: FRAME_WIDTH,
      bottom: FRAME_HEIGHT,
    });
  });

  it("clears on empty text, invalid rect and scroll", () => {
    const { result } = setup();
    send(selection());
    send(selection({ text: "", rect: null, anchorSelector: "" }));
    expect(result.current).toBeNull();

    send(selection());
    send(selection({ rect: { left: 9, top: 0, right: 1, bottom: 1 } }));
    expect(result.current).toBeNull();

    send(selection());
    expect(result.current).not.toBeNull();
    send({ type: "scroll", scrollX: 0, scrollY: 100 });
    expect(result.current).toBeNull();
  });

  it("clears when disabled or the origin changes", () => {
    const { result, rerender } = setup();
    send(selection());
    rerender({ o: ORIGIN, on: false });
    expect(result.current).toBeNull();
    send(selection());
    expect(result.current).toBeNull();
    rerender({ o: ORIGIN, on: true });
    expect(result.current).toBeNull();

    send(selection());
    expect(result.current).not.toBeNull();
    rerender({ o: OTHER_ORIGIN, on: true });
    expect(result.current).toBeNull();
  });

  it("stays idle without an origin", () => {
    const { result } = setup(null);
    send(selection());
    expect(result.current).toBeNull();
  });
});
