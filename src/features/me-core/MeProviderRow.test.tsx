/**
 * 服务商页主体（inline-v4）：模型连续列表、悬停测试、开关、点名字进详情、
 * 「添加模型」同块切换、「管理服务商」里停用 / 删除（删除单独确认）。
 */
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ME_RESOURCE_STATUS, type MeKey, type MeModel, type MeProvider } from "./meCoreTypes";
import { MeProviderRow } from "./MeProviderRow";

const api = vi.hoisted(() => ({
  listKeys: vi.fn(async (_id: string): Promise<MeKey[]> => []),
  listModels: vi.fn(async (): Promise<MeModel[]> => []),
  patchModel: vi.fn(async (_id: string, _patch: unknown) => ({})),
  patchProvider: vi.fn(async (_id: string, _patch: unknown) => ({})),
  testKey: vi.fn(async (_p: string, _k: string, _m?: string) => ({ ok: true, latency_ms: 120 })),
  testProvider: vi.fn(),
}));
vi.mock("./meCoreApi", () => api);

const preset = vi.hoisted(() => ({
  discoverModels: vi.fn(async (_input: unknown): Promise<unknown> => ({ ok: true, models: [] })),
  bulkCreateModels: vi.fn(async (_id: string, _items: unknown[]) => {}),
}));
vi.mock("./model-config/mePresetApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mePresetApi: () => preset,
}));
const syncSavedModels = vi.hoisted(() => vi.fn(async () => [] as string[]));
vi.mock("./model-config/meCapabilitySync", () => ({ syncSavedModels }));

const PROVIDER: MeProvider = {
  id: "qwen",
  type: "openai_compatible",
  name: "通义千问",
  enabled: true,
  status: ME_RESOURCE_STATUS.OK,
  last_error: null,
  key_count: 2,
  enabled_key_count: 1,
  model_count: 2,
  config: {},
  effective_origin: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  revision: "r1",
};

const model = (id: string, extra: Partial<MeModel> = {}): MeModel => ({
  model_id: id,
  provider_id: "qwen",
  display_name: null,
  enabled: true,
  config: { provider_model_name: id, context_window: 131072, supports_tools: true },
  revision: "r1",
  ...extra,
});

const key = (slot: number, enabled: boolean): MeKey => ({
  key_ref: `keychain:qwen/${slot}`,
  provider_id: "qwen",
  enabled,
  secret: { set: true },
  status: "ready",
  last_error: null,
  revision: "r1",
});

const discovered = (id: string) => ({
  id,
  label: id,
  kind: "chat",
  context_window: null,
  capabilities: {},
  configured_as: null,
});

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
});

function renderRow(models = [model("qwen-plus"), model("qwen-max", { enabled: false })]) {
  const onOpenModel = vi.fn();
  const onChanged = vi.fn();
  render(
    <MeProviderRow
      provider={PROVIDER}
      type={undefined}
      models={models}
      onChanged={onChanged}
      onOpenModel={onOpenModel}
    />,
  );
  return { onOpenModel, onChanged };
}

describe("MeProviderRow（inline-v4）", () => {
  it("一行写名字和真实标签，上下文和价格不在行上；点名字进详情，开关改启用不进详情", async () => {
    const { onOpenModel } = renderRow();
    expect(screen.getByText("2 个模型")).toBeTruthy();
    const row = screen.getByTestId("me-model-row-qwen-plus");
    expect(row.textContent).toContain("128K");
    expect(row.textContent).toContain("工具");
    expect(row.textContent).not.toMatch(/¥|\$/);
    fireEvent.click(screen.getByTestId("me-model-open-qwen-plus"));
    expect(onOpenModel).toHaveBeenCalledWith("qwen-plus");

    onOpenModel.mockClear();
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "启用 Qwen Max" })));
    expect(api.patchModel).toHaveBeenCalledWith("qwen-max", { enabled: true });
    expect(onOpenModel).not.toHaveBeenCalled();
  });

  it("测试：每把已启用的 Key 各测一次这个模型，结果按 Key 写在行下面；再点收起", async () => {
    api.listKeys.mockResolvedValueOnce([key(1, true), key(2, false), key(3, true)]);
    api.testKey
      .mockResolvedValueOnce({ ok: true, latency_ms: 120 })
      .mockResolvedValueOnce({ ok: false, error: { message: "403 Forbidden" } } as never);
    renderRow();
    const button = screen.getByTestId("me-model-test-qwen-plus");
    await act(async () => fireEvent.click(button));
    expect(api.testKey).toHaveBeenCalledTimes(2);
    expect(api.testKey).toHaveBeenCalledWith("qwen", "keychain:qwen/1", "qwen-plus");
    expect(api.testKey).toHaveBeenCalledWith("qwen", "keychain:qwen/3", "qwen-plus");
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Key 1 连接正常");
    expect(status.textContent).toContain("Key 3");
    expect(status.textContent).toContain("403");
    await act(async () => fireEvent.click(button));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("添加模型：同一块切成选择模式，只列上游还没加的；勾一个点添加批量写入后切回列表", async () => {
    preset.discoverModels.mockResolvedValueOnce({
      ok: true,
      models: [discovered("qwen-plus"), discovered("qwen-turbo"), discovered("qwen-long")],
    });
    api.listModels.mockResolvedValueOnce([model("qwen-plus")]);
    const { onChanged } = renderRow([model("qwen-plus")]);
    fireEvent.click(screen.getByTestId("me-models-add"));
    await screen.findByText("qwen-turbo");
    expect(screen.queryByTestId("me-managed-models")).toBeNull();
    expect(screen.getByText("2 个模型")).toBeTruthy();
    const save = screen.getByTestId("me-add-models-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByText("qwen-long"));
    expect(screen.getByText("已选 1 个")).toBeTruthy();
    await act(async () => fireEvent.click(save));
    expect(preset.bulkCreateModels).toHaveBeenCalledWith("qwen", [
      { provider_model_name: "qwen-long" },
    ]);
    expect(onChanged).toHaveBeenCalled();
    expect(screen.getByTestId("me-managed-models")).toBeTruthy();
  });

  it("添加模型拉不到：一行红字，仍可手动添加；取消回到列表", async () => {
    preset.discoverModels.mockResolvedValueOnce({
      ok: false,
      error: { code: "NOT_SUPPORTED" },
    });
    renderRow();
    fireEvent.click(screen.getByTestId("me-models-add"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByTestId("me-manual-model-input")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByTestId("me-managed-models")).toBeTruthy();
  });

  it("StrictMode 双挂载只让最后一次拉取回填，不并发 PATCH（409）", async () => {
    render(
      <StrictMode>
        <MeProviderRow
          provider={PROVIDER}
          type={undefined}
          models={[]}
          onChanged={() => {}}
          onOpenModel={() => {}}
        />
      </StrictMode>,
    );
    fireEvent.click(screen.getByTestId("me-models-add"));
    await waitFor(() => expect(syncSavedModels).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncSavedModels).toHaveBeenCalledTimes(1);
  });

  it("停用和删除收在「管理服务商」里；删除还要单独确认一次", async () => {
    renderRow();
    expect(screen.queryByRole("button", { name: "删除这家服务商" })).toBeNull();
    fireEvent.click(screen.getByTestId("me-provider-manage"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除这家服务商" }));
    const confirm = screen.getByTestId("me-provider-delete-confirm");
    expect(confirm.className).toContain("text-danger");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("me-provider-delete-confirm")).toBeNull();

    fireEvent.click(screen.getByTestId("me-provider-manage"));
    await act(async () =>
      fireEvent.click(await screen.findByRole("menuitem", { name: "停用这家服务商" })),
    );
    expect(api.patchProvider).toHaveBeenCalledWith("qwen", { enabled: false });
  });
});
