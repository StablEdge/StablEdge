import { describe, expect, it } from "vitest";
import { PEEK_DOCK_SIDE } from "./peekDockPrefs";
import { PEEK_SIDE, dockPeek, peekEnterOffset, peekRatioAt } from "./peekGeometry";

const frame = { left: 100, top: 50, width: 1600, height: 800 };
const conversation = { left: 400, top: 50, width: 1300, height: 800 };
const MIN_W = 540;
const SPLITTER = 8;
const left = { side: PEEK_DOCK_SIDE.LEFT, ratio: 0.4 };
const right = { side: PEEK_DOCK_SIDE.RIGHT, ratio: 0.4 };

describe("dockPeek", () => {
  it("docks on the left edge of the conversation and reserves its width", () => {
    expect(dockPeek(frame, conversation, left, MIN_W, SPLITTER)).toEqual({
      region: { side: PEEK_SIDE.LEFT, left: 300, top: 0, width: 520, height: 800 },
      overlay: false,
      reserve: 528,
    });
  });

  it("docks on the right edge when the setting says right", () => {
    const dock = dockPeek(frame, conversation, right, MIN_W, SPLITTER);
    expect(dock.region).toEqual({
      side: PEEK_SIDE.RIGHT,
      left: 1080,
      top: 0,
      width: 520,
      height: 800,
    });
    expect(dock.overlay).toBe(false);
  });

  it("only touches the conversation, never the panes beside it", () => {
    const dock = dockPeek(frame, conversation, left, MIN_W, SPLITTER);
    expect(dock.region.left).toBeGreaterThanOrEqual(conversation.left - frame.left);
    expect(dock.region.left + dock.region.width).toBeLessThanOrEqual(
      conversation.left - frame.left + conversation.width,
    );
  });

  it("floats over the conversation when the remainder would be below its minimum", () => {
    const narrow = { ...conversation, width: 900 };
    const dock = dockPeek(frame, narrow, left, MIN_W, SPLITTER);
    expect(dock.overlay).toBe(true);
    expect(dock.reserve).toBe(0);
    expect(dock.region.width).toBe(360);
  });

  it("floats on the chosen side of the whole frame without a conversation pane", () => {
    expect(dockPeek(frame, null, right, MIN_W, SPLITTER)).toEqual({
      region: { side: PEEK_SIDE.RIGHT, left: 960, top: 0, width: 640, height: 800 },
      overlay: true,
      reserve: 0,
    });
    const zero = { left: 0, top: 0, width: 0, height: 0 };
    expect(dockPeek(frame, zero, left, MIN_W, SPLITTER).region.left).toBe(0);
  });
});

describe("peekRatioAt", () => {
  it("measures from the left edge for a left dock", () => {
    expect(peekRatioAt(400 + 650, conversation, left)).toBeCloseTo(0.5);
  });

  it("measures from the right edge for a right dock", () => {
    expect(peekRatioAt(400 + 1300 - 325, conversation, right)).toBeCloseTo(0.25);
  });

  it("returns 0 for an unmeasured conversation", () => {
    expect(peekRatioAt(10, { left: 0, width: 0 }, left)).toBe(0);
  });
});

describe("peekEnterOffset", () => {
  it("slides in from the dock side", () => {
    expect(peekEnterOffset(PEEK_SIDE.LEFT, 48)).toBe("translate3d(-48px, 0, 0)");
    expect(peekEnterOffset(PEEK_SIDE.RIGHT, 48)).toBe("translate3d(48px, 0, 0)");
  });
});
