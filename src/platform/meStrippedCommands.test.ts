/**
 * Me 问题清单 3.2：StablEdge Me 里宿主没注册的命令不发 IPC，直接拒绝；团队版照常发。
 * 形态是模块求值时的常量，每个用例重置模块后动态导入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => "ok"));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  invoke: invokeMock,
}));

describe("Me 下剥掉的命令", () => {
  beforeEach(() => {
    vi.resetModules();
    invokeMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("Me：名单里的命令不发 IPC，抛 ME_COMMAND_STRIPPED", async () => {
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    const { invokeCommand, CommandError } = await import("./invoke");
    const { ME_COMMAND_STRIPPED } = await import("./meStrippedCommands");
    const error: unknown = await invokeCommand("sync_deactivate").catch((e: unknown) => e);
    expect(CommandError.is(error) && error.code).toBe(ME_COMMAND_STRIPPED);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("Me：名单外的命令照常发", async () => {
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    const { invokeCommand } = await import("./invoke");
    await expect(invokeCommand("me_core_status")).resolves.toBe("ok");
    expect(invokeMock).toHaveBeenCalledWith("me_core_status", undefined);
  });

  it("团队版：名单里的命令也照常发", async () => {
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "");
    const { invokeCommand } = await import("./invoke");
    await expect(invokeCommand("sync_deactivate")).resolves.toBe("ok");
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
