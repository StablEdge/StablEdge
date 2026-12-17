/**
 * ChipDragShellController 的生命周期与松手结果：start / 轮询 / 松手交宿主 / 插件 end 及其竞态。
 * 降级与兜底（中继不可用、轮询失败、失焦取消、兜底定时）见 chipDragController.fallback.test.ts。
 */
import { describe, expect, it } from "vitest";
import {
  PLUGIN_CHIP_DRAG_SIGNAL as SIGNAL,
  type PluginChipDragPollResult,
} from "../../../platform/pluginChipDrag";
import { CHIP_DRAG_ERROR, CHIP_DRAG_REASON as REASON } from "./constants";
import {
  DECL,
  DRAG,
  END,
  flush,
  frame,
  harness,
  INSERTED,
  INSTANCE,
  NOT_INSERTED,
  SETTLED_ELSEWHERE,
  signalled,
  START,
} from "./chipDragController.testUtils";

describe("ChipDragShellController 生命周期与松手结果", () => {
  it("start relays to main, shows the host preview and polls the system cursor", async () => {
    const h = harness();
    let settled = false;
    const { started } = await h.begin();
    void started.then(() => {
      settled = true;
    });
    expect(h.relay).toHaveBeenCalledWith(START);
    expect(h.preview.show).toHaveBeenCalledWith(DECL);
    expect(h.poll).toHaveBeenCalledWith({ instance_id: INSTANCE, drag_id: DRAG });
    expect(h.preview.moveTo).toHaveBeenCalledWith({ x: 10, y: 20 });
    // 离开本窗口：预览隐藏（交主窗口画）。
    h.frames.push(frame({ over_self: null, over_main: true }));
    await h.step();
    expect(h.preview.moveTo).toHaveBeenLastCalledWith(null);
    expect(h.controller.activeDragId).toBe(DRAG);
    expect(h.signal).not.toHaveBeenCalled();
    // start 的回包和主窗口内拖拽一样挂到拖拽结束。
    expect(settled).toBe(false);
    expect(h.fallbacks).toHaveLength(1);
  });

  it("move phases are ignored: coordinates come only from the host cursor", async () => {
    const h = harness();
    await h.begin();
    await expect(
      h.controller.handle({ phase: "move", drag_id: DRAG, x: 1, y: 2 }),
    ).resolves.toEqual({});
    expect(h.relay).toHaveBeenCalledTimes(1);
  });

  it("escape cancels and stops polling", async () => {
    const h = harness();
    h.frames.push(frame({ escape_down: true }));
    const { started } = await h.begin();
    signalled(h.signal, SIGNAL.CANCEL, REASON.ESCAPE);
    expect(h.preview.hide).toHaveBeenCalled();
    expect(h.controller.activeDragId).toBeNull();
    expect(h.tasks).toHaveLength(0);
    await expect(started).resolves.toEqual(NOT_INSERTED);
    expect(h.fallbacks).toHaveLength(0);
  });

  it("the first released frame hands the drop to the host at once (no grace period)", async () => {
    const h = harness();
    h.frames.push(frame({ over_self: null, over_main: true }));
    h.frames.push(frame({ primary_down: false, over_self: null, over_main: true }));
    const { started } = await h.begin();
    expect(h.signal).not.toHaveBeenCalled();
    await h.step();
    signalled(h.signal, SIGNAL.RELEASE, REASON.RELEASED);
    expect(h.signal).toHaveBeenCalledTimes(1);
    expect(h.controller.activeDragId).toBeNull();
    expect(h.preview.hide).toHaveBeenCalled();
    expect(h.tasks).toHaveLength(0);
    // 落点由宿主代发，壳页不再走中继。
    expect(h.relay).toHaveBeenCalledTimes(1);
    // 宿主落下后主窗口应答已插入：start 的回包是 inserted:true。
    await expect(started).resolves.toEqual(INSERTED);
    expect(h.fallbacks).toHaveLength(0);
  });

  it("releasing outside the main window also goes to the host, which decides to cancel", async () => {
    const h = harness();
    h.signal.mockResolvedValueOnce({ delivered: true, inserted: false });
    h.frames.push(frame({ primary_down: false, over_self: null, over_main: false }));
    const { started } = await h.begin();
    signalled(h.signal, SIGNAL.RELEASE, REASON.RELEASED);
    await expect(started).resolves.toEqual(NOT_INSERTED);
  });

  it("a release the host already settled (delivered:false) or rejected finishes not inserted", async () => {
    const late = harness();
    late.signal.mockResolvedValueOnce({ delivered: false, inserted: false });
    late.frames.push(frame({ primary_down: false, over_main: true }));
    const lateDrag = await late.begin();
    await expect(lateDrag.started).resolves.toEqual(NOT_INSERTED);

    const forged = harness();
    forged.signal.mockRejectedValueOnce(
      Object.assign(new Error("forged"), { code: "PLUGIN_CHIP_DRAG_END_REJECTED" }),
    );
    forged.frames.push(frame({ primary_down: false, over_main: true }));
    const forgedDrag = await forged.begin();
    await expect(forgedDrag.started).resolves.toEqual(NOT_INSERTED);
  });

  it("a plugin end after release returns delivered:false without relaying", async () => {
    const h = harness();
    h.frames.push(frame({ primary_down: false, over_main: true }));
    const { started } = await h.begin();
    await expect(h.controller.handle(END)).resolves.toEqual(SETTLED_ELSEWHERE);
    expect(h.relay).toHaveBeenCalledTimes(1);
    expect(h.signal).toHaveBeenCalledTimes(1);
    await expect(started).resolves.toEqual(INSERTED);
  });

  it("a plugin end racing an in-flight release settles start only once, from the release", async () => {
    const h = harness();
    let answer: (value: { delivered: boolean; inserted: boolean }) => void = () => undefined;
    h.signal.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    h.frames.push(frame({ primary_down: false, over_main: true }));
    const { started } = await h.begin();
    let settledWith: unknown[] = [];
    void started.then((value) => {
      settledWith = [...settledWith, value];
    });
    await expect(h.controller.handle(END)).resolves.toEqual(SETTLED_ELSEWHERE);
    await flush();
    expect(settledWith).toEqual([]);
    answer({ delivered: true, inserted: true });
    await flush();
    expect(settledWith).toEqual([INSERTED]);
    expect(h.relay).toHaveBeenCalledTimes(1);
  });

  it("a plugin end the host already settled (session expired) is not an error and sends no cancel", async () => {
    let calls = 0;
    const h = harness(async () => {
      calls += 1;
      if (calls === 1) return { decl: DECL };
      throw Object.assign(new Error("gone"), { code: CHIP_DRAG_ERROR.SESSION_EXPIRED });
    });
    const { started } = await h.begin();
    await expect(h.controller.handle(END)).resolves.toEqual(SETTLED_ELSEWHERE);
    expect(h.signal).not.toHaveBeenCalled();
    await expect(started).resolves.toEqual(NOT_INSERTED);
  });

  it("a poll that lands after the plugin end does not release a second time", async () => {
    const h = harness();
    let answer: (value: PluginChipDragPollResult) => void = () => undefined;
    h.poll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { started } = await h.begin();
    await expect(h.controller.handle(END)).resolves.toEqual(INSERTED);
    answer(frame({ primary_down: false, over_main: true }));
    await flush();
    expect(h.signal).not.toHaveBeenCalled();
    await expect(started).resolves.toEqual(INSERTED);
  });

  it("end relays the drop, stops polling and returns inserted", async () => {
    const h = harness();
    const { started } = await h.begin();
    await expect(h.controller.handle(END)).resolves.toEqual(INSERTED);
    expect(h.relay).toHaveBeenLastCalledWith(END);
    expect(h.preview.hide).toHaveBeenCalled();
    expect(h.tasks).toHaveLength(0);
    expect(h.signal).not.toHaveBeenCalled();
    await expect(started).resolves.toEqual(INSERTED);
    expect(h.fallbacks).toHaveLength(0);
  });

  it("a late end after cancel is a no-op returning delivered:false", async () => {
    const h = harness();
    h.frames.push(frame({ escape_down: true }));
    const { started } = await h.begin();
    await expect(h.controller.handle(END)).resolves.toEqual(SETTLED_ELSEWHERE);
    expect(h.relay).toHaveBeenCalledTimes(1);
    await expect(started).resolves.toEqual(NOT_INSERTED);
  });

  it("end for an unknown drag id returns inserted:false", async () => {
    const h = harness();
    await h.begin();
    await expect(h.controller.handle({ phase: "end", drag_id: "other" })).resolves.toEqual(
      SETTLED_ELSEWHERE,
    );
    expect(h.relay).toHaveBeenCalledTimes(1);
  });

  it("end that arrives before start settles waits for it", async () => {
    let releaseStart: (value: unknown) => void = () => undefined;
    const h = harness(async (params) =>
      params.phase === "start"
        ? new Promise((resolve) => {
            releaseStart = resolve;
          })
        : { inserted: true },
    );
    const started = h.controller.handle(START);
    const ended = h.controller.handle(END);
    await flush();
    expect(h.relay).toHaveBeenCalledTimes(1);
    releaseStart({ decl: DECL });
    await expect(started).resolves.toEqual(INSERTED);
    await expect(ended).resolves.toEqual(INSERTED);
    expect(h.relay.mock.calls.map(([params]) => params.phase)).toEqual(["start", "end"]);
  });

  it("a new start supersedes the old drag without a cancel signal (host supersedes)", async () => {
    const h = harness();
    const first = await h.begin();
    await h.begin({ ...START, drag_id: "d2" });
    expect(h.controller.activeDragId).toBe("d2");
    expect(h.preview.hide).toHaveBeenCalled();
    expect(h.signal).not.toHaveBeenCalled();
    await expect(first.started).resolves.toEqual(NOT_INSERTED);
  });
});
