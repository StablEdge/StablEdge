import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeKey } from "./meCoreTypes";

const api = vi.hoisted(() => ({
  createKey: vi.fn(),
  deleteKey: vi.fn(),
  meKeyDelete: vi.fn(),
  meKeySet: vi.fn(),
}));
vi.mock("./meCoreApi", () => api);

import { addMeProviderKey, nextKeySlot, removeMeProviderKey } from "./meKeyPoolOps";

const key = (ref: string): MeKey => ({
  key_ref: ref,
  provider_id: "qwen",
  enabled: true,
  secret: { set: true },
  status: "ok",
  last_error: null,
  revision: "r",
});

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue(undefined);
});

describe("meKeyPool", () => {
  it("新序号取本应用写的最大序号 + 1，忽略别家和手写引用", () => {
    expect(nextKeySlot("qwen", [])).toBe("1");
    expect(
      nextKeySlot("qwen", [
        key("keychain:qwen/1"),
        key("keychain:qwen/3"),
        key("keychain:glm/9"),
        key("env:X"),
      ]),
    ).toBe("4");
  });

  it("加一把：先写钥匙串再加引用，返回新引用", async () => {
    const ref = await addMeProviderKey("qwen", [key("keychain:qwen/1")], "  sk-x ");
    expect(ref).toBe("keychain:qwen/2");
    expect(api.meKeySet).toHaveBeenCalledWith("qwen", "2", "sk-x");
    expect(api.createKey).toHaveBeenCalledWith("qwen", "keychain:qwen/2");
    expect(api.meKeySet.mock.invocationCallOrder[0]).toBeLessThan(
      api.createKey.mock.invocationCallOrder[0],
    );
  });

  it("删一把：删引用后清掉本应用的明文；手写引用不碰钥匙串", async () => {
    await removeMeProviderKey("qwen", "keychain:qwen/2");
    expect(api.deleteKey).toHaveBeenCalledWith("qwen", "keychain:qwen/2");
    expect(api.meKeyDelete).toHaveBeenCalledWith("qwen", "2");
    api.meKeyDelete.mockClear();
    await removeMeProviderKey("qwen", "env:X");
    expect(api.meKeyDelete).not.toHaveBeenCalled();
  });
});
