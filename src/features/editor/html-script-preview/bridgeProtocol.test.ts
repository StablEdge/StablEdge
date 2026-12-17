/**
 * 脚本预览桥消息：只收会话源 + 当前 iframe 的消息，逐字段校验、截断。
 */
import { describe, expect, it, vi } from "vitest";
import {
  acceptBridgeEvent,
  parseBridgeData,
  postToPreview,
  SELECTION_SELECTOR_MAX_CHARS,
  SELECTION_TEXT_MAX_CHARS,
} from "./bridgeProtocol";
import { BRIDGE_CHANNEL } from "./constants";

const ORIGIN = "http://127.0.0.1:40123";
const frame = {} as Window;
const other = {} as Window;

function event(data: unknown, origin = ORIGIN, source: Window | null = frame) {
  return { data, origin, source } as Pick<MessageEvent, "origin" | "source" | "data">;
}

describe("parseBridgeData", () => {
  it("ignores messages from other channels and unknown types", () => {
    expect(parseBridgeData(null)).toBeNull();
    expect(parseBridgeData("ready")).toBeNull();
    expect(parseBridgeData({ channel: "other", type: "ready" })).toBeNull();
    expect(parseBridgeData({ channel: BRIDGE_CHANNEL, type: "eval" })).toBeNull();
  });

  it("normalises scroll and clamps text", () => {
    expect(
      parseBridgeData({ channel: BRIDGE_CHANNEL, type: "scroll", scrollX: "1", scrollY: 20 }),
    ).toEqual({ type: "scroll", scroll: { x: 0, y: 20 } });
    const long = "x".repeat(1000);
    const parsed = parseBridgeData({
      channel: BRIDGE_CHANNEL,
      type: "script-error",
      message: long,
    });
    expect(parsed).toEqual({ type: "script-error", message: "x".repeat(300) });
  });

  it("requires a string html for snapshots", () => {
    expect(
      parseBridgeData({ channel: BRIDGE_CHANNEL, type: "snapshot", requestId: "r", html: 1 }),
    ).toBeNull();
    expect(
      parseBridgeData({
        channel: BRIDGE_CHANNEL,
        type: "snapshot",
        requestId: "r",
        html: "<p>x</p>",
        scrollX: 3,
        scrollY: 4,
        blankCanvases: 2.7,
      }),
    ).toEqual({
      type: "snapshot",
      requestId: "r",
      html: "<p>x</p>",
      scroll: { x: 3, y: 4 },
      blankCanvases: 2,
    });
  });
});

describe("parseBridgeData selection", () => {
  const rect = { left: 1, top: 2, right: 30, bottom: 40 };
  const base = {
    channel: BRIDGE_CHANNEL,
    type: "selection",
    text: "hello",
    rect,
    anchorSelector: "body > p:nth-of-type(2)",
    scroll: { x: 3, y: 4 },
  };

  it("parses a valid selection", () => {
    expect(parseBridgeData(base)).toEqual({
      type: "selection",
      text: "hello",
      rect,
      anchorSelector: "body > p:nth-of-type(2)",
      scroll: { x: 3, y: 4 },
    });
  });

  it("falls back on wrong field types", () => {
    expect(
      parseBridgeData({
        ...base,
        text: 5,
        anchorSelector: null,
        rect: "r",
        scroll: { x: "1", y: NaN },
      }),
    ).toEqual({
      type: "selection",
      text: "",
      rect: null,
      anchorSelector: "",
      scroll: { x: 0, y: 0 },
    });
    expect(parseBridgeData({ ...base, scroll: undefined })).toMatchObject({
      scroll: { x: 0, y: 0 },
    });
  });

  it("accepts text and selector at the limit", () => {
    const parsed = parseBridgeData({
      ...base,
      text: "t".repeat(SELECTION_TEXT_MAX_CHARS),
      anchorSelector: "s".repeat(SELECTION_SELECTOR_MAX_CHARS),
    });
    expect(parsed).toMatchObject({
      text: "t".repeat(SELECTION_TEXT_MAX_CHARS),
      anchorSelector: "s".repeat(SELECTION_SELECTOR_MAX_CHARS),
    });
  });

  it("drops the whole message when text or selector is over the limit", () => {
    const longText = { ...base, text: "t".repeat(SELECTION_TEXT_MAX_CHARS + 1) };
    const longSelector = {
      ...base,
      anchorSelector: "s".repeat(SELECTION_SELECTOR_MAX_CHARS + 1),
    };
    expect(parseBridgeData(longText)).toBeNull();
    expect(parseBridgeData(longSelector)).toBeNull();
  });

  it("rejects invalid rects", () => {
    const bad = [
      null,
      { left: 1, top: 2, right: 30 },
      { ...rect, left: "1" },
      { ...rect, right: Infinity },
      { ...rect, bottom: NaN },
      { ...rect, right: 0 },
      { ...rect, bottom: 1 },
    ];
    for (const value of bad) {
      expect(parseBridgeData({ ...base, rect: value })).toMatchObject({ rect: null });
    }
    const empty = { left: 5, top: 5, right: 5, bottom: 5 };
    expect(parseBridgeData({ ...base, rect: empty })).toMatchObject({ rect: empty });
  });
});

describe("acceptBridgeEvent", () => {
  const ready = { channel: BRIDGE_CHANNEL, type: "ready", scrollX: 0, scrollY: 0, title: "t" };

  it("accepts only the session origin and the current frame window", () => {
    expect(acceptBridgeEvent(event(ready), ORIGIN, frame)?.type).toBe("ready");
    expect(acceptBridgeEvent(event(ready, "http://127.0.0.1:1"), ORIGIN, frame)).toBeNull();
    expect(acceptBridgeEvent(event(ready, "null"), ORIGIN, frame)).toBeNull();
    expect(acceptBridgeEvent(event(ready, ORIGIN, other), ORIGIN, frame)).toBeNull();
    expect(acceptBridgeEvent(event(ready), null, frame)).toBeNull();
    expect(acceptBridgeEvent(event(ready), ORIGIN, null)).toBeNull();
  });
});

describe("postToPreview", () => {
  it("targets the session origin with the bridge channel", () => {
    const postMessage = vi.fn();
    postToPreview({ postMessage } as unknown as Window, ORIGIN, {
      type: "snapshot-request",
      requestId: "r1",
    });
    expect(postMessage).toHaveBeenCalledWith(
      { channel: BRIDGE_CHANNEL, type: "snapshot-request", requestId: "r1" },
      ORIGIN,
    );
  });
});
