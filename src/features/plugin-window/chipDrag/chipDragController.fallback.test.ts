/**
 * ChipDragShellController 的降级与兜底：中继不可用、轮询失败、失焦 / 插件取消 / 卸载，
 * 以及 start 回包的兜底定时。生命周期与松手结果见 chipDragController.test.ts。
 */
import { describe, expect, it } from "vitest";
import { PLUGIN_CHIP_DRAG_SIGNAL as SIGNAL } from "../../../platform/pluginChipDrag";
import { PLUGIN_CHIP_DRAG_MAX_MS } from "../../chat/plugin-chip-drag/constants";
import { DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS } from "../../plugin-workspace/bridgeConstants";
import {
  CHIP_DRAG_ERROR,
  CHIP_DRAG_OUTCOME_FALLBACK_MS,
  CHIP_DRAG_REASON as REASON,
  RELAY_UNAVAILABLE_HOST_CODE,
} from "./constants";
import {
  DECL,
  DRAG,
  END,
  frame,
  harness,
  NOT_INSERTED,
  signalled,
  START,
} from "./chipDragController.testUtils";

describe("ChipDragShellController 降级与兜底", () => {
  it("relay unavailable on start maps to PLUGIN_CHIP_DRAG_RELAY_UNAVAILABLE and cancels", async () => {
    const h = harness(async () => {
      throw Object.assign(new Error("down"), { code: RELAY_UNAVAILABLE_HOST_CODE });
    });
    await expect(h.controller.handle(START)).rejects.toMatchObject({
      code: CHIP_DRAG_ERROR.RELAY_UNAVAILABLE,
    });
    signalled(h.signal, SIGNAL.CANCEL, REASON.RELAY_UNAVAILABLE);
    expect(h.poll).not.toHaveBeenCalled();
  });

  it("other relay errors on start (not declared) pass through unchanged", async () => {
    const h = harness(async () => {
      throw Object.assign(new Error("nope"), { code: CHIP_DRAG_ERROR.CHIP_NOT_DECLARED });
    });
    await expect(h.controller.handle(START)).rejects.toMatchObject({
      code: CHIP_DRAG_ERROR.CHIP_NOT_DECLARED,
    });
  });

  it("end relay failure cancels without retry", async () => {
    let calls = 0;
    const h = harness(async () => {
      calls += 1;
      if (calls === 1) return { decl: DECL };
      throw Object.assign(new Error("timeout"), { code: RELAY_UNAVAILABLE_HOST_CODE });
    });
    const { started } = await h.begin();
    await expect(h.controller.handle(END)).rejects.toMatchObject({
      code: CHIP_DRAG_ERROR.RELAY_UNAVAILABLE,
    });
    expect(calls).toBe(2);
    signalled(h.signal, SIGNAL.CANCEL, REASON.RELAY_UNAVAILABLE);
    await expect(started).resolves.toEqual(NOT_INSERTED);
  });

  it("window blur, plugin cancel and dispose cancel with their reasons", async () => {
    const blur = harness();
    const blurDrag = await blur.begin();
    blur.controller.onBlur();
    signalled(blur.signal, SIGNAL.CANCEL, REASON.BLUR);
    await expect(blurDrag.started).resolves.toEqual(NOT_INSERTED);

    const plugin = harness();
    const pluginDrag = await plugin.begin();
    await plugin.controller.handle({ phase: "cancel", drag_id: DRAG });
    signalled(plugin.signal, SIGNAL.CANCEL, REASON.PLUGIN);
    await expect(pluginDrag.started).resolves.toEqual(NOT_INSERTED);

    const unmount = harness();
    const unmountDrag = await unmount.begin();
    unmount.controller.dispose();
    signalled(unmount.signal, SIGNAL.CANCEL, REASON.UNMOUNT);
    await expect(unmountDrag.started).resolves.toEqual(NOT_INSERTED);
  });

  it("blur without an active drag does nothing", () => {
    const h = harness();
    h.controller.onBlur();
    h.controller.dispose();
    expect(h.signal).not.toHaveBeenCalled();
  });

  it("poll failure (pointer unavailable / session expired) cancels", async () => {
    const h = harness();
    h.poll.mockRejectedValueOnce(
      Object.assign(new Error("expired"), { code: CHIP_DRAG_ERROR.SESSION_EXPIRED }),
    );
    const { started } = await h.begin();
    signalled(h.signal, SIGNAL.CANCEL, REASON.POINTER_UNAVAILABLE);
    expect(h.controller.activeDragId).toBeNull();
    await expect(started).resolves.toEqual(NOT_INSERTED);
  });

  it("the fallback finishes start as not inserted and cancels a drag that is still live", async () => {
    const h = harness();
    const { started } = await h.begin();
    expect(h.fallbacks).toHaveLength(1);
    h.fallbacks.shift()?.();
    signalled(h.signal, SIGNAL.CANCEL, REASON.TIMEOUT);
    expect(h.controller.activeDragId).toBeNull();
    await expect(started).resolves.toEqual(NOT_INSERTED);
  });

  it("the fallback also finishes start when the host never answers the release", async () => {
    const h = harness();
    h.signal.mockImplementationOnce(() => new Promise(() => undefined));
    h.frames.push(frame({ primary_down: false, over_main: true }));
    const { started } = await h.begin();
    signalled(h.signal, SIGNAL.RELEASE, REASON.RELEASED);
    h.fallbacks.shift()?.();
    await expect(started).resolves.toEqual(NOT_INSERTED);
    // 拖拽已交宿主，兜底不再补发 cancel。
    expect(h.signal).toHaveBeenCalledTimes(1);
  });

  it("the fallback outlasts the drag cap so a last-moment drop can still land", () => {
    expect(CHIP_DRAG_OUTCOME_FALLBACK_MS).toBeGreaterThan(PLUGIN_CHIP_DRAG_MAX_MS);
    expect(CHIP_DRAG_OUTCOME_FALLBACK_MS).toBeLessThan(DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS);
  });
});
