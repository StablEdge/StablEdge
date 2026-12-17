/**
 * 服务商头部的 Key 浮层（inline-v4）：「N 把已启用」+「配置 Key」，浮层里 Key 1/2/3，
 * 勾号即启停、删除要再确认、底部「添加 API Key」加完自动测一次。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ME_RESOURCE_STATUS, type MeKey } from "./meCoreTypes";
import { MeKeyPool } from "./MeKeyPool";

const api = vi.hoisted(() => ({
  listKeys: vi.fn(async (_id: string): Promise<MeKey[]> => []),
  patchKey: vi.fn(async (_p: string, _k: string, _patch: unknown) => ({})),
  testKey: vi.fn(async (_p: string, _k: string) => ({ ok: true, latency_ms: 90 })),
}));
vi.mock("./meCoreApi", () => api);

const ops = vi.hoisted(() => ({
  addMeProviderKey: vi.fn(async (_p: string, _keys: MeKey[], _secret: string) => "keychain:qwen/3"),
  removeMeProviderKey: vi.fn(async (_p: string, _ref: string) => {}),
}));
vi.mock("./meKeyPoolOps", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...ops,
}));

const key = (slot: number, enabled: boolean, extra: Partial<MeKey> = {}): MeKey => ({
  key_ref: `keychain:qwen/${slot}`,
  provider_id: "qwen",
  enabled,
  secret: { set: true },
  status: ME_RESOURCE_STATUS.OK,
  last_error: null,
  revision: "r1",
  ...extra,
});

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
});

async function openPanel(keys: MeKey[], onChanged = vi.fn()) {
  api.listKeys.mockResolvedValue(keys);
  render(<MeKeyPool providerId="qwen" canTest onChanged={onChanged} />);
  if (keys.length) await screen.findByText(/把已启用/);
  fireEvent.click(screen.getByTestId("me-key-config"));
  return onChanged;
}

describe("MeKeyPool（头部「配置 Key」浮层）", () => {
  it("头部写已启用数量；浮层里按顺序叫 Key 1/2，不读回密钥，失败原因写在行下", async () => {
    await openPanel([
      key(1, true),
      key(2, false),
      key(3, true, {
        status: ME_RESOURCE_STATUS.ERROR,
        last_error: { message: "401 invalid key" },
      }),
    ]);
    expect(screen.getByText("2 把已启用")).toBeTruthy();
    const rows = await screen.findAllByTestId("me-key-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Key 1"),
      expect.stringContaining("Key 2"),
      expect.stringContaining("Key 3"),
    ]);
    expect(rows[2].textContent).toContain("401 invalid key");
    expect(document.body.textContent).not.toContain("keychain:");
  });

  it("勾号就是启停：点 Key 2 的勾号启用它", async () => {
    const onChanged = await openPanel([key(1, true), key(2, false)]);
    const toggle = await screen.findByRole("button", { name: "启用 Key 2" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => fireEvent.click(toggle));
    expect(api.patchKey).toHaveBeenCalledWith("qwen", "keychain:qwen/2", { enabled: true });
    expect(onChanged).toHaveBeenCalled();
  });

  it("删除要再点一次红字「确认删除」，取消就不删", async () => {
    await openPanel([key(1, true), key(2, true)]);
    fireEvent.click(await screen.findByRole("button", { name: "删除 Key 2" }));
    expect(ops.removeMeProviderKey).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", { name: "确认删除" });
    expect(confirm.className).toContain("text-danger");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("button", { name: "确认删除" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "删除 Key 2" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "确认删除" })));
    expect(ops.removeMeProviderKey).toHaveBeenCalledWith("qwen", "keychain:qwen/2");
  });

  it("没有 Key 时浮层里写还没有；「添加 API Key」展开输入，回车添加并自动测一次", async () => {
    await openPanel([]);
    expect(await screen.findByText("还没有 Key")).toBeTruthy();
    fireEvent.click(screen.getByTestId("me-key-add"));
    const input = screen.getByTestId("me-key-pool-input");
    fireEvent.change(input, { target: { value: "sk-new" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(ops.addMeProviderKey).toHaveBeenCalledWith("qwen", [], "sk-new");
    expect(api.testKey).toHaveBeenCalledWith("qwen", "keychain:qwen/3");
  });
});
