import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  pickKey: { current: "model-y" },
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../api/client", () => ({ apiClient: { getAgent: vi.fn() } }));
vi.mock("../../api/channel", () => ({
  getChannelConfig: vi.fn().mockResolvedValue({ enabled: true, accounts: [] }),
  setChannelConfig: vi.fn(),
}));
// 真的级联选择器是多层弹出菜单；这里只看每行当前显示的 key 和选中后写回了什么。
vi.mock("../../components/Chat/ModelSelector", () => ({
  ModelCascader: ({
    selectedKey,
    onSelectModel,
  }: {
    selectedKey: string;
    onSelectModel: (key: string) => void;
  }) => (
    <button type="button" onClick={() => onSelectModel(mocks.pickKey.current)}>
      {`pick:${selectedKey || "none"}`}
    </button>
  ),
}));

import { AGENT_SLOTS, useModelStore, type AgentSlot } from "../../stores/modelStore";
import { useDelistedSlotNoticeStore } from "./delistedSlotNotice";
import { DelistedModelsNotice } from "./DelistedModelsNotice";

const CATALOG = new Set(["model-y"]);
const model = (key: string) => ({ key, label: key, displayName: key });
const assignmentsOf = (patch: Partial<Record<AgentSlot, string>>) =>
  ({
    ...Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])),
    ...patch,
  }) as Record<AgentSlot, string>;

/** 模拟 sidecar 的整表校验：任一非 null key 不在目录里就整笔拒绝，否则回写整表。 */
function sidecarLike(cmd: string, args?: { assignments?: Record<string, unknown> }) {
  if (cmd !== CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE) return Promise.resolve({ data: {} });
  const wire = args?.assignments ?? {};
  for (const slot of AGENT_SLOTS) {
    const value = wire[slot];
    if (typeof value === "string" && !CATALOG.has(value)) {
      return Promise.reject(new Error(`Model '${value}' not found or disabled`));
    }
  }
  return Promise.resolve({
    success: true,
    data: Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, wire[slot] ?? null])),
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("下架弹窗：逐行改选立即生效", () => {
  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    mocks.invokeCmd.mockImplementation(sidecarLike);
    mocks.pickKey.current = "model-y";
    useDelistedSlotNoticeStore.setState({ cleared: {} });
    useModelStore.setState({
      models: [model("model-y")],
      catalogStatus: "ready",
      assignments: assignmentsOf({ agent: "model-x", planner: "model-x" }),
      slotEfforts: {},
    });
  });

  it("改选第一行后，第二行标「已改为跟随默认」且仍可改选", async () => {
    render(<DelistedModelsNotice />);
    const [first] = screen.getAllByText("pick:model-x");

    fireEvent.click(first);

    expect(await screen.findByText("已下架，已改为跟随默认")).toBeInTheDocument();
    expect(screen.getByText("pick:model-y")).toBeInTheDocument();
    expect(useModelStore.getState().assignments).toMatchObject({ agent: "model-y", planner: "" });

    fireEvent.click(screen.getByText("pick:none"));

    await waitFor(() => expect(useModelStore.getState().assignments.planner).toBe("model-y"));
    // 只剩已改好的行：弹窗自己收起。
    await waitFor(() => expect(screen.queryByText("部分模型已下架")).toBeNull());
  });

  it("保存失败时显示界面文案而不是原始错误，并回到待改选", async () => {
    mocks.invokeCmd.mockImplementation(() => Promise.reject(new Error("raw sidecar failure")));
    render(<DelistedModelsNotice />);

    fireEvent.click(screen.getAllByText("pick:model-x")[0]);

    expect(await screen.findByText("保存失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText(/raw sidecar failure/)).toBeNull();
    expect(screen.getAllByText("pick:model-x")).toHaveLength(2);
  });

  it("选的模型不在目录里时给出准确说法，不发请求", async () => {
    mocks.pickKey.current = "model-z";
    render(<DelistedModelsNotice />);

    fireEvent.click(screen.getAllByText("pick:model-x")[0]);

    expect(await screen.findByText(/当前模型已下线或不存在/)).toBeInTheDocument();
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(
      CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE,
      expect.anything(),
    );
  });
});
