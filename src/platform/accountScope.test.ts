import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.fn();
vi.mock("./invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import {
  captureAccountScopeToken,
  clearAccountScopeToken,
  initializeAccountScopeToken,
  installAccountScopeToken,
  isCurrentAccountScopeToken,
  resetAccountScopeForTest,
  type AccountScopeToken,
} from "./accountScope";

const token = (principalKey: string, generation: number): AccountScopeToken => ({
  authTenantId: `tenant-${principalKey}`,
  principalKey,
  storageTenantKey: `storage-${principalKey}`,
  storageUserKey: `user-${principalKey}`,
  generation,
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  resetAccountScopeForTest();
});

describe("account scope token lifecycle", () => {
  it("rejects an A generation after switching A→B→A", () => {
    const firstA = token("a", 1);
    installAccountScopeToken(firstA);
    installAccountScopeToken(token("b", 2));
    installAccountScopeToken(token("a", 3));

    expect(isCurrentAccountScopeToken(firstA)).toBe(false);
    expect(captureAccountScopeToken()?.generation).toBe(3);
  });

  it("drops a delayed token response invalidated by write freeze", async () => {
    let resolveLoad!: (value: AccountScopeToken) => void;
    invokeCmdMock.mockReturnValue(
      new Promise<AccountScopeToken>((resolve) => {
        resolveLoad = resolve;
      }),
    );

    const pending = initializeAccountScopeToken();
    clearAccountScopeToken();
    resolveLoad(token("old", 1));

    await expect(pending).rejects.toThrow("SCOPE_TOKEN_LOAD_INVALIDATED");
    expect(captureAccountScopeToken()).toBeNull();
  });
});
