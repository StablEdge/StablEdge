import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getChannelConfig: vi.fn(),
  setChannelConfig: vi.fn(),
  state: {
    models: [{ key: "deepseek-flash" }],
    catalogStatus: "ready",
    assignments: {} as Record<string, string>,
    updateAssignment: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  getChannelConfig: mocks.getChannelConfig,
  setChannelConfig: mocks.setChannelConfig,
}));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: (sel: (s: Record<string, unknown>) => unknown) => sel(mocks.state),
}));
// 真的级联选择器是多层弹出菜单；这里只关心选中之后写回了哪里。
vi.mock("../../components/Chat/ModelSelector", () => ({
  ModelCascader: ({ onSelectModel }: { onSelectModel: (key: string) => void }) => (
    <button type="button" onClick={() => onSelectModel("deepseek-flash")}>
      pick
    </button>
  ),
}));

import { DelistedModelsNotice } from "./DelistedModelsNotice";

const staleAccount = {
  provider: "lark",
  account_id: "team-bot",
  enabled: true,
  outbound_peer_allowlist: [],
  model_key: "old-model",
};

describe("DelistedModelsNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.catalogStatus = "ready";
    mocks.state.models = [{ key: "deepseek-flash" }];
    mocks.state.assignments = {};
    mocks.state.updateAssignment.mockResolvedValue(undefined);
    mocks.getChannelConfig.mockResolvedValue({ enabled: true, accounts: [] });
  });

  it("角色模型下架时弹窗，就地改选写回角色分配", () => {
    mocks.state.assignments = { planner: "gpt-retired" };
    const { getByText } = render(<DelistedModelsNotice />);

    expect(getByText("model.role.planner.title")).toBeTruthy();
    expect(getByText("gpt-retired")).toBeTruthy();
    fireEvent.click(getByText("pick"));

    expect(mocks.state.updateAssignment).toHaveBeenCalledWith("planner", "deepseek-flash");
  });

  it("连接模型下架时就地改选，只改那一个连接", async () => {
    const config = {
      enabled: true,
      accounts: [staleAccount, { ...staleAccount, account_id: "other", model_key: "qwen" }],
    };
    mocks.getChannelConfig.mockResolvedValue(config);
    mocks.setChannelConfig.mockImplementation(async (next) => next);
    mocks.state.models = [{ key: "deepseek-flash" }, { key: "qwen" }];
    const { findByText, getByText, queryByText } = render(<DelistedModelsNotice />);

    expect(await findByText("old-model")).toBeTruthy();
    fireEvent.click(getByText("pick"));

    expect(mocks.setChannelConfig).toHaveBeenCalledWith({
      enabled: true,
      accounts: [{ ...staleAccount, model_key: "deepseek-flash" }, config.accounts[1]],
    });
    // 保存回来的配置里已没有下架项，弹窗自己收起。
    await waitFor(() => expect(queryByText("model.delisted.title")).toBeNull());
  });

  it("稍后只压住这一组", () => {
    mocks.state.assignments = { planner: "gpt-retired" };
    const { getByText, queryByText } = render(<DelistedModelsNotice />);

    fireEvent.click(getByText("model.delisted.later"));
    expect(queryByText("model.delisted.title")).toBeNull();
  });

  it("目录没加载成功时不弹，免得把每个设置都误报成下架", async () => {
    mocks.state.catalogStatus = "error";
    mocks.state.assignments = { planner: "gpt-retired" };
    const { queryByText } = render(<DelistedModelsNotice />);

    await waitFor(() => expect(queryByText("model.delisted.title")).toBeNull());
    expect(mocks.getChannelConfig).not.toHaveBeenCalled();
  });
});
