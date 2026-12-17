import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountScopeToken } from "./accountScope";

const invokeCmdMock = vi.fn();
vi.mock("./invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import {
  captureAccountScopeToken,
  requireAccountScopeToken,
  resetAccountScopeForTest,
} from "./accountScope";
import { CMD } from "./commands";
import { bootstrapPluginWindow } from "./pluginWindows";

const TOKEN: AccountScopeToken = {
  authTenantId: "tenant-a",
  principalKey: "a",
  storageTenantKey: "storage-a",
  storageUserKey: "user-a",
  generation: 7,
};
const BOOTSTRAP = { window_id: "w1" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  // 关掉 test 模式下「未初始化时返回测试令牌」的回退，按真实应用的状态验证壳页。
  vi.stubEnv("MODE", "production");
  resetAccountScopeForTest();
  invokeCmdMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetAccountScopeForTest();
});

describe("bootstrapPluginWindow account scope", () => {
  it("has no token before bootstrap, so plugin writes would fail", () => {
    expect(captureAccountScopeToken()).toBeNull();
    expect(() => requireAccountScopeToken()).toThrow("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
  });

  it("resolves only after the scope token is installed", async () => {
    const token = deferred<AccountScopeToken>();
    invokeCmdMock.mockImplementation((cmd: string) =>
      cmd === CMD.AUTH_GET_SCOPE_TOKEN ? token.promise : Promise.resolve(BOOTSTRAP),
    );
    let settled = false;
    const pending = bootstrapPluginWindow().then((value) => {
      settled = true;
      return value;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.PLUGIN_WINDOW_BOOTSTRAP);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AUTH_GET_SCOPE_TOKEN);
    expect(settled).toBe(false);

    token.resolve(TOKEN);
    await expect(pending).resolves.toEqual(BOOTSTRAP);
    expect(requireAccountScopeToken()).toEqual(TOKEN);
  });

  it("fails the bootstrap when the scope token cannot be loaded", async () => {
    invokeCmdMock.mockImplementation((cmd: string) =>
      cmd === CMD.AUTH_GET_SCOPE_TOKEN
        ? Promise.reject(new Error("denied"))
        : Promise.resolve(BOOTSTRAP),
    );
    await expect(bootstrapPluginWindow()).rejects.toThrow("denied");
    expect(captureAccountScopeToken()).toBeNull();
  });
});
