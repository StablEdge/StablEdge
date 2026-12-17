/**
 * 服务商详情两页的接线（inline-v4 ④）：头部「配置 Key」，点模型名进模型详情（上下文、价格、删除都在），
 * 左上角返回回到列表；测试和开关不进详情（MeProviderRow.test 已测）。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ME_RESOURCE_STATUS, type MeModel, type MeProvider } from "./meCoreTypes";
import { MeProviderDetail } from "./MeProviderDetail";

vi.mock("./meCoreApi", () => ({
  listKeys: vi.fn(async () => []),
  patchKey: vi.fn(),
  testKey: vi.fn(),
  testProvider: vi.fn(),
  patchModel: vi.fn(async () => ({})),
  patchProvider: vi.fn(async () => ({})),
  deleteModel: vi.fn(async () => {}),
  listModels: vi.fn(async () => []),
}));

const PROVIDER: MeProvider = {
  id: "minimax",
  type: "openai_compatible",
  name: "MiniMax",
  enabled: true,
  status: ME_RESOURCE_STATUS.OK,
  last_error: null,
  key_count: 1,
  enabled_key_count: 1,
  model_count: 1,
  config: {},
  effective_origin: "https://api.minimaxi.com/v1",
  revision: "r1",
};

const MODEL: MeModel = {
  model_id: "minimax-m4",
  provider_id: "minimax",
  display_name: "MiniMax M4",
  enabled: true,
  config: {
    provider_model_name: "MiniMax-M4",
    context_window: 1_000_000,
    pricing: { currency: "CNY", input: 2.1, output: 8.4 },
  },
  revision: "r1",
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("MeProviderDetail（服务商页 ↔ 模型详情）", () => {
  it("头部有「配置 Key」；点模型名进详情，上下文 / 价格 / 删除都在，返回回到列表", async () => {
    render(
      <MeProviderDetail
        provider={PROVIDER}
        type={undefined}
        models={[MODEL]}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId("me-key-config")).toBeTruthy();
    const row = screen.getByTestId("me-model-row-minimax-m4");
    expect(row.textContent).toContain("1M");
    expect(row.textContent).not.toContain("¥");

    fireEvent.click(screen.getByTestId("me-model-open-minimax-m4"));
    expect(screen.getByTestId("me-model-detail-minimax-m4")).toBeTruthy();
    expect(screen.getByText("MiniMax-M4")).toBeTruthy();
    const context = screen.getByTestId("me-model-attr-context-input") as HTMLInputElement;
    expect(context.value).toMatch(/1/);
    expect(screen.getByText("价格")).toBeTruthy();
    expect(screen.getByTestId("me-model-delete")).toBeTruthy();
    expect(screen.queryByTestId("me-key-config")).toBeNull();

    fireEvent.click(screen.getByTestId("me-model-back"));
    expect(screen.getByTestId("me-model-row-minimax-m4")).toBeTruthy();
  });
});
