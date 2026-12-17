import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd: invoke }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));

const { claimColleagueCard, useColleagueCardLock } = await import("./colleagueCardLock");

const settles = () =>
  invoke.mock.calls.filter(([cmd]) => cmd === CMD.MOBILE_COLLEAGUE_SETTLE).map(([, args]) => args);

beforeEach(() => {
  invoke.mockReset();
});

describe("同事卡的宿主锁（同事三线接口 §6）", () => {
  it("手机正在确认：桌面不发送、不关卡，提示手机处理中", async () => {
    invoke.mockResolvedValue("phone");
    const action = vi.fn(async () => true);
    const { result } = renderHook(() => useColleagueCardLock("k1"));
    let ran = true;
    await act(async () => {
      ran = await result.current.run(action);
    });
    expect(ran).toBe(false);
    expect(action).not.toHaveBeenCalled();
    expect(result.current.phoneBusy).toBe(true);
    expect(settles()).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(CMD.MOBILE_COLLEAGUE_CLAIM, { needId: "q:k1" });
  });

  it("桌面抢到锁：作答了就关卡，没答成把锁放回", async () => {
    invoke.mockResolvedValue("claimed");
    const { result } = renderHook(() => useColleagueCardLock("k1"));
    await act(async () => {
      await result.current.run(async () => true);
      await result.current.run(async () => false);
    });
    expect(settles()).toEqual([
      { needId: "q:k1", reason: "answered" },
      { needId: "q:k1", reason: null },
    ]);
    expect(result.current.phoneBusy).toBe(false);
  });

  it("执行抛错也把锁放回", async () => {
    invoke.mockResolvedValue("claimed");
    const { result } = renderHook(() => useColleagueCardLock("k1"));
    await act(async () => {
      await expect(
        result.current.run(async () => {
          throw new Error("network down");
        }),
      ).rejects.toThrow("network down");
    });
    expect(settles()).toEqual([{ needId: "q:k1", reason: null }]);
  });

  it("没有手机登记过、或抢锁命令失败时，桌面照常处理", async () => {
    invoke.mockResolvedValueOnce("not_armed");
    expect(await claimColleagueCard("q:k3")).toBe(true);
    invoke.mockRejectedValueOnce(new Error("ipc down"));
    expect(await claimColleagueCard("q:k3")).toBe(true);
  });
});
