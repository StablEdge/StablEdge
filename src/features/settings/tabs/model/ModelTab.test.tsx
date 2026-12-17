import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { AGENT_SLOTS } from "../../../../stores/modelStore";
import { usePromptCacheTtlStore } from "../../../../stores/promptCacheTtlStore";

/** agent 槽的标题（12-13 由「对话兜底模型」改名）。 */
const AGENT_SLOT_TITLE = "默认对话模型";

const GENERAL_SETTINGS = {
  agent_safety_confirmation_enabled: true,
  harness_enabled: true,
  lite_granular_todos_enabled: false,
  max_iterations: 0,
  prompt_cache_ttl: "1h",
};

const {
  storeState,
  loadModels,
  loadAssignments,
  updateAssignment,
  setFallbackModels,
  fetchAgentGeneralSettings,
  patchAgentGeneralSettings,
} = vi.hoisted(() => ({
  storeState: {
    models: [
      {
        key: "m/cheap",
        label: "Cheap",
        displayName: "Cheap",
        thinkingEfforts: [
          { id: "low", display_name: "低" },
          { id: "high", display_name: "高" },
        ],
      },
      {
        key: "claude-opus-5-wn",
        label: "Claude Opus 5",
        displayName: "Claude Opus 5",
        promptCacheTtls: ["5m", "1h"],
      },
      // 名字像支持时长，但目录没列档位：P-013 后不按名字猜。
      { key: "claude-no-ttl", label: "Claude No TTL", displayName: "Claude No TTL" },
    ],
    assignments: Object.fromEntries(
      ["agent", "planner", "critic", "subagent_fast", "subagent", "subagent_deep", "vision"].map(
        (s) => [s, ""],
      ),
    ) as Record<string, string>,
    slotEfforts: {} as Record<string, string>,
    fallbackModels: [] as string[],
    loading: false,
    assignmentsLoadError: null as string | null,
  },
  loadModels: vi.fn(),
  loadAssignments: vi.fn(),
  updateAssignment: vi.fn(),
  setFallbackModels: vi.fn(),
  fetchAgentGeneralSettings: vi.fn(),
  patchAgentGeneralSettings: vi.fn(),
}));

vi.mock("../../../../stores/modelStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../stores/modelStore")>();
  return {
    ...actual,
    useModelStore: (selector?: (state: Record<string, unknown>) => unknown) => {
      const state = {
        ...storeState,
        loadModels,
        loadAssignments,
        updateAssignment,
        setFallbackModels,
      };
      return selector ? selector(state) : state;
    },
  };
});

vi.mock("../agent/generalSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/generalSettings")>();
  return {
    ...actual,
    fetchAgentGeneralSettings,
    patchAgentGeneralSettings,
  };
});

import { ModelTab } from "./ModelTab";

describe("ModelTab", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    storeState.loading = false;
    storeState.assignmentsLoadError = null;
    storeState.fallbackModels = [];
    setFallbackModels.mockReset();
    setFallbackModels.mockResolvedValue(undefined);
    // 用例会改指派来切换 TTL 那一段的形态，逐条复位。
    storeState.assignments = Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""]));
    storeState.slotEfforts = {};
    loadModels.mockReset();
    loadAssignments.mockReset();
    updateAssignment.mockReset();
    fetchAgentGeneralSettings.mockReset();
    patchAgentGeneralSettings.mockReset();
    fetchAgentGeneralSettings.mockResolvedValue(GENERAL_SETTINGS);
    patchAgentGeneralSettings.mockResolvedValue({ ...GENERAL_SETTINGS, prompt_cache_ttl: "5m" });
    usePromptCacheTtlStore.setState({
      value: "1h",
      loaded: false,
      loading: false,
      saving: false,
      error: null,
    });
  });

  it("每个已登记槽位都渲染出已解析的标题与说明", async () => {
    render(<ModelTab />);
    await screen.findByText(AGENT_SLOT_TITLE);

    // 不抄译文（会与 locale 文件双份维护后漂移），只断言 i18n 键都命中了——
    // 漏加 model.role.<slot>.title 时 i18next 会把裸键当文案渲染出来。
    for (const slot of AGENT_SLOTS) {
      for (const key of [`model.role.${slot}.title`, `model.role.${slot}.desc`]) {
        expect(screen.queryByText(key)).not.toBeInTheDocument();
      }
    }

    // 槽数对齐 AGENT_SLOTS（写死数字漏渲染不红）+ 兜底链「添加」；未设置档写「跟随「…」」也算（Q-615）。
    expect(screen.getAllByRole("button", { name: /选择模型|跟随「/ })).toHaveLength(
      AGENT_SLOTS.length + 1,
    );
  });

  it("失败切换顺序：列出已配置项并可上移 / 移除", async () => {
    storeState.fallbackModels = ["m/cheap", "m/gone"];
    render(<ModelTab />);
    await screen.findByText("失败切换顺序");

    expect(screen.getByText("1. Cheap")).toBeInTheDocument();
    // 已下线 / 未开通的模型保留原 key 并提示切换时会跳过。
    expect(screen.getByText("2. m/gone")).toBeInTheDocument();
    expect(screen.getByText("当前账号未开通此模型，切换时会跳过")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "上移" })[1]);
    expect(setFallbackModels).toHaveBeenLastCalledWith(["m/gone", "m/cheap"]);
    await user.click(screen.getAllByRole("button", { name: "移除" })[0]);
    expect(setFallbackModels).toHaveBeenLastCalledWith(["m/gone"]);
  });

  it("兜底模型链为空时显示随机兜底说明", async () => {
    render(<ModelTab />);
    expect(await screen.findByText("未配置，失败时从已开通模型中随机选择")).toBeInTheDocument();
  });

  it("子代理三档未设置时显示回落目标", async () => {
    storeState.assignments.subagent = "m/cheap";
    render(<ModelTab />);
    await screen.findByText(AGENT_SLOT_TITLE);

    // 快速档回落标准档；标准档已设不提示；深度档回落默认对话模型。回落目标写在选择框里（Q-615）。
    expect(screen.getByRole("button", { name: /跟随「子代理 · 标准」/ })).toBeInTheDocument();
    const deep = new RegExp(`跟随「${AGENT_SLOT_TITLE}」`);
    expect(screen.getAllByRole("button", { name: deep })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /跟随「/ })).toHaveLength(2);
  });

  it("L11：编排关闭时「结果复核」标未生效并给出去开启的链接，选择器仍可用", async () => {
    fetchAgentGeneralSettings.mockResolvedValue({ ...GENERAL_SETTINGS, harness_enabled: false });
    render(<ModelTab />);

    expect(await screen.findByText("未生效")).toBeInTheDocument();
    expect(screen.getByText(/「复杂任务编排」已关闭/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "去开启" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /选择模型|跟随「/ })).toHaveLength(
      AGENT_SLOTS.length + 1,
    );
  });

  it("编排开着时「结果复核」照常显示", async () => {
    render(<ModelTab />);
    await screen.findByText(AGENT_SLOT_TITLE);
    await waitFor(() => expect(fetchAgentGeneralSettings).toHaveBeenCalled());
    expect(screen.queryByText("未生效")).not.toBeInTheDocument();
  });

  it("不再提供单独的「默认模型」入口（与对话输入框重复）", async () => {
    render(<ModelTab />);
    await screen.findByText(AGENT_SLOT_TITLE);

    // 12-13 起 agent 槽改名「默认对话模型」：只能有这一行，不能再多出一个独立的默认模型入口。
    expect(screen.getAllByText(AGENT_SLOT_TITLE)).toHaveLength(1);
  });

  it("挂载时拉取模型列表与角色分配", async () => {
    render(<ModelTab />);

    await waitFor(() => {
      expect(loadModels).toHaveBeenCalled();
      expect(loadAssignments).toHaveBeenCalled();
    });
  });

  it("加载中只显示占位，不渲染角色行", async () => {
    storeState.loading = true;
    render(<ModelTab />);

    expect(await screen.findByText("加载模型列表…")).toBeInTheDocument();
    expect(screen.queryByText(AGENT_SLOT_TITLE)).not.toBeInTheDocument();
  });

  it("指派的模型在目录里列了档位才给出缓存有效期选择：默认 1 小时，可保存 5 分钟", async () => {
    const user = userEvent.setup();
    storeState.assignments.agent = "claude-opus-5-wn";
    render(<ModelTab />);

    // 12-01：只有一行，行标题写全「Claude 提示词缓存时长」，不再挂小节标题。
    expect(await screen.findByText("Claude 提示词缓存时长")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /提示词缓存/ })).not.toBeInTheDocument();
    const trigger = await screen.findByRole("button", { name: "1 小时（默认）" });
    await user.click(trigger);
    await user.click(screen.getByRole("option", { name: "5 分钟" }));

    await waitFor(() => {
      expect(patchAgentGeneralSettings).toHaveBeenCalledWith({ prompt_cache_ttl: "5m" });
    });
    expect(usePromptCacheTtlStore.getState().value).toBe("5m");
    expect(await screen.findByRole("button", { name: "5 分钟" })).toBeInTheDocument();
  });

  it("没指派列了档位的模型时整行隐藏——摆了就是假控件", async () => {
    render(<ModelTab />); // 默认全未配置

    await screen.findByText(AGENT_SLOT_TITLE);
    expect(screen.queryByText("Claude 提示词缓存时长")).not.toBeInTheDocument();
    expect(screen.queryByText(/无需选择/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "1 小时（默认）" })).not.toBeInTheDocument();
  });

  it("两个槽选同一模型时各自显示、各自修改思考强度", async () => {
    const user = userEvent.setup();
    storeState.assignments.agent = "m/cheap";
    storeState.assignments.planner = "m/cheap";
    storeState.slotEfforts = { agent: "high" };
    render(<ModelTab />);
    await screen.findByText(AGENT_SLOT_TITLE);

    const [agentTrigger, plannerTrigger] = screen.getAllByTestId("model-cascader-trigger");
    expect(agentTrigger).toHaveTextContent("Cheap · 高");
    expect(plannerTrigger).toHaveTextContent("Cheap");
    expect(plannerTrigger).not.toHaveTextContent("高");

    await user.click(plannerTrigger);
    await user.click(await screen.findByText("低"));
    expect(updateAssignment).toHaveBeenCalledWith("planner", "m/cheap", "low");
  });

  it("读取指派失败时显示警告，点重试重新读取", async () => {
    const user = userEvent.setup();
    storeState.assignmentsLoadError = "AGENT_OP_FAILED";
    render(<ModelTab />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("读取当前模型指派失败，显示的可能不是实际生效的设置");
    await waitFor(() => expect(loadAssignments).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(loadAssignments).toHaveBeenCalledTimes(2);
  });

  it("读取指派正常时不显示警告", async () => {
    render(<ModelTab />);
    await screen.findByText(AGENT_SLOT_TITLE);

    expect(screen.queryByText(/读取当前模型指派失败/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("未配置归入不能选", async () => {
    storeState.assignments.agent = "";
    storeState.assignments.planner = "m/cheap";
    render(<ModelTab />);

    await screen.findByText(AGENT_SLOT_TITLE);
    expect(screen.queryByText("Claude 提示词缓存时长")).not.toBeInTheDocument();
  });

  it("只看目录档位，不按模型名猜", async () => {
    storeState.assignments.agent = "claude-no-ttl";
    render(<ModelTab />);

    await screen.findByText(AGENT_SLOT_TITLE);
    expect(screen.queryByText("Claude 提示词缓存时长")).not.toBeInTheDocument();
  });
});
