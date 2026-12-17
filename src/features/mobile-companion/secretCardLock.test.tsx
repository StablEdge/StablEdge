import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd: invoke }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));

const { claimSecretCard, useSecretCardLock } = await import("./secretCardLock");

const settles = () =>
  invoke.mock.calls.filter(([cmd]) => cmd === CMD.MOBILE_SECRET_SETTLE).map(([, args]) => args);

beforeEach(() => {
  invoke.mockReset();
});

describe("密钥类卡片的宿主锁（§6.22）", () => {
  it("手机正在填写：桌面不执行操作、不关卡，提示手机处理中", async () => {
    invoke.mockResolvedValue("phone");
    const action = vi.fn(async () => true);
    const reply = vi.fn();
    const { result } = renderHook(() => useSecretCardLock("k1"));
    await act(() => result.current.run(action));
    await act(() => result.current.answer(reply));
    expect(action).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect(result.current.phoneBusy).toBe(true);
    expect(settles()).toEqual([]);
    expect(invoke).toHaveBeenCalledWith(CMD.MOBILE_SECRET_CLAIM, { needId: "q:k1" });
  });

  it("桌面抢到锁：写入成功就关卡，失败把锁放回", async () => {
    invoke.mockResolvedValue("claimed");
    const { result } = renderHook(() => useSecretCardLock("k1"));
    await act(() => result.current.run(async () => true));
    await act(() => result.current.run(async () => false));
    expect(settles()).toEqual([
      { needId: "q:k1", reason: "answered" },
      { needId: "q:k1", reason: null },
    ]);
    expect(result.current.phoneBusy).toBe(false);
  });

  it("写入抛错也把锁放回", async () => {
    invoke.mockResolvedValue("claimed");
    const { result } = renderHook(() => useSecretCardLock("k1"));
    await act(async () => {
      await expect(
        result.current.run(async () => {
          throw new Error("keyring locked");
        }),
      ).rejects.toThrow("keyring locked");
    });
    expect(settles()).toEqual([{ needId: "q:k1", reason: null }]);
  });

  it("拒绝 / 保留同样先抢锁，抢到就回答并关卡", async () => {
    invoke.mockResolvedValue("claimed");
    const reply = vi.fn();
    const { result } = renderHook(() => useSecretCardLock("k2"));
    await act(() => result.current.answer(reply));
    expect(reply).toHaveBeenCalledTimes(1);
    expect(settles()).toEqual([{ needId: "q:k2", reason: "answered" }]);
  });

  it("没有手机登记过、或抢锁命令失败时，桌面照常处理", async () => {
    invoke.mockResolvedValueOnce("not_armed");
    expect(await claimSecretCard("q:k3")).toBe(true);
    invoke.mockRejectedValueOnce(new Error("ipc down"));
    expect(await claimSecretCard("q:k3")).toBe(true);
  });
});
