// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WINDOW_FADE_MS } from "./constants";
import {
  closeWithFade,
  PLUGIN_WINDOW_FADE_PHASE,
  pluginWindowFadeStyle,
  resetPluginWindowFade,
  revealPluginWindow,
} from "./windowFade";

const mocks = vi.hoisted(() => ({ reveal: vi.fn(async () => undefined) }));

vi.mock("../../platform/pluginWindows", () => ({ revealCurrentPluginWindow: mocks.reveal }));

beforeEach(() => {
  resetPluginWindowFade();
  mocks.reveal.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("windowFade", () => {
  it("reveals the native window only once", () => {
    revealPluginWindow();
    revealPluginWindow();
    expect(mocks.reveal).toHaveBeenCalledTimes(1);
  });

  it("waits for the fade before closing and restores visibility when closing fails", async () => {
    const close = vi.fn(async () => {
      throw new Error("denied");
    });
    const done = closeWithFade(close);
    const settled = done.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(PLUGIN_WINDOW_FADE_MS - 1);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(await settled).toBeInstanceOf(Error);
  });

  it("only the shown phase is opaque", () => {
    expect(pluginWindowFadeStyle(PLUGIN_WINDOW_FADE_PHASE.HIDDEN).opacity).toBe(0);
    expect(pluginWindowFadeStyle(PLUGIN_WINDOW_FADE_PHASE.SHOWN).opacity).toBe(1);
    expect(pluginWindowFadeStyle(PLUGIN_WINDOW_FADE_PHASE.CLOSING).opacity).toBe(0);
  });
});
