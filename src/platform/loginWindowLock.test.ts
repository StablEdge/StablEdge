import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommand = vi.hoisted(() => vi.fn());
const setMainWindowSizingSuspended = vi.hoisted(() => vi.fn());

vi.mock("./invoke", () => ({ invokeCommand }));
vi.mock("./windowSize", () => ({ setMainWindowSizingSuspended }));
vi.mock("./log", () => ({ logger: { error: vi.fn() } }));

import { CMD } from "./commands";
import { resetLoginWindowLockForTest, setLoginWindowLocked } from "./loginWindowLock";

function commands(): string[] {
  return invokeCommand.mock.calls.map(([cmd]) => cmd as string);
}

describe("loginWindowLock", () => {
  beforeEach(() => {
    resetLoginWindowLockForTest();
    vi.clearAllMocks();
    invokeCommand.mockResolvedValue(undefined);
  });

  it("StrictMode 的 锁→解锁→锁 只落地一次锁", async () => {
    void setLoginWindowLocked(true);
    void setLoginWindowLocked(false);
    await setLoginWindowLocked(true);

    expect(commands()).toEqual([CMD.WINDOW_LOCK_SIZE]);
    expect(setMainWindowSizingSuspended).toHaveBeenLastCalledWith(true);
  });

  it("锁在途时期望改为解锁，锁完成后补发解锁", async () => {
    let finishLock!: () => void;
    invokeCommand.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishLock = resolve;
        }),
    );

    const pending = setLoginWindowLocked(true);
    void setLoginWindowLocked(false);
    finishLock();
    await pending;

    expect(commands()).toEqual([CMD.WINDOW_LOCK_SIZE, CMD.WINDOW_UNLOCK_SIZE]);
    expect(setMainWindowSizingSuspended).toHaveBeenLastCalledWith(false);
  });

  it("新旧登录页实例交错卸载/挂载后，最终离开登录页一定解锁", async () => {
    // 旧实例挂载 → Fast Refresh：旧实例清理、新实例挂载 → 登录成功：新实例卸载。
    await setLoginWindowLocked(true);
    void setLoginWindowLocked(false);
    void setLoginWindowLocked(true);
    await setLoginWindowLocked(false);

    expect(commands()).toEqual([CMD.WINDOW_LOCK_SIZE, CMD.WINDOW_UNLOCK_SIZE]);
  });

  it("未锁过时声明解锁不发指令（不打扰岛形态等其它窗口状态）", async () => {
    await setLoginWindowLocked(false);
    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("指令失败不死循环，下一次期望变化仍会下发", async () => {
    invokeCommand.mockRejectedValueOnce(new Error("boom"));
    await setLoginWindowLocked(true);
    await setLoginWindowLocked(false);

    expect(commands()).toEqual([CMD.WINDOW_LOCK_SIZE, CMD.WINDOW_UNLOCK_SIZE]);
  });
});
