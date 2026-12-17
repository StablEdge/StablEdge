import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import {
  useConfigStore,
  type PromptOverride,
  type UserConfig,
  type UserConfigPatch,
} from "../../../../stores/configStore";

const { sidecarFetchMock, harness } = vi.hoisted(() => ({
  sidecarFetchMock: vi.fn(),
  harness: { enabled: true as boolean | null },
}));

vi.mock("../../../../platform/sidecar", () => ({
  sidecarFetch: (path: string) => sidecarFetchMock(path),
}));
// 编排开关走另一条 sidecar 接口；这里直接给值，免得混进提示词接口的调用计数。
vi.mock("../agent/useHarnessEnabled", () => ({ useHarnessEnabled: () => harness.enabled }));

import { PromptOverrideSection } from "./PromptOverrideSection";

const BUILTIN_AGENT = "内置 agent 角色";
const BUILTIN_CHAT = "内置 chat 角色";
const ENTERPRISE_AGENT = "企业 agent 角色";

function slot(pipeline: string, source: string, content: string) {
  return { pipeline, slot: "role", source, revision: "r", content };
}

// 段落名刻意用夹具专属字样：预览的说明文案里也会出现"Shell / 文件写盘规则"，
// 用真实段落名会同时匹配到说明文字。
const UNEDITABLE_SECTION = "只读段落甲";
const AGENT_FULL_PROMPT = `安全边界\n${BUILTIN_AGENT}\n${UNEDITABLE_SECTION}`;

function preview(pipeline: string, content: string) {
  return { pipeline, chars: content.length, content };
}

const BUILTIN_BASELINES = {
  slots: [slot("agent", "builtin", BUILTIN_AGENT), slot("chat", "builtin", BUILTIN_CHAT)],
  previews: [preview("agent", AGENT_FULL_PROMPT), preview("chat", BUILTIN_CHAT)],
};
const ENTERPRISE_BASELINES = {
  slots: [slot("agent", "enterprise", ENTERPRISE_AGENT)],
  previews: [preview("agent", AGENT_FULL_PROMPT)],
};

const MY_ADDITION: PromptOverride = {
  schemaVersion: 1,
  pipeline: "agent",
  slot: "role",
  content: "我的补充",
  enabled: true,
  updatedAt: 1,
};
const CHAT_ADDITION: PromptOverride = { ...MY_ADDITION, pipeline: "chat", content: "聊天补充" };

function baseConfig(overrides: PromptOverride[] = []): UserConfig {
  return {
    knowledgeBasePath: "/kb",
    knowledgeBaseAvailability: "available",
    knowledgeBaseExternal: true,
    legacySharedKbPath: "/home/StablEdge/KnowledgeBase",
    legacySharedKbPresent: false,
    pluginDataPath: null,
    accessScope: "restricted",
    setupCompleted: true,
    outputRetentionDays: 30,
    aiRuntimeBudgetBytes: 1024,
    allowUnsignedPlugins: true,
    promptOverrides: overrides,
    pluginStudioEnabled: false,
    agentReadsUserTerminalLogs: true,
    pluginBlobItemLimitBytes: 64 * 1024 * 1024,
    pluginBlobTotalLimitBytes: 512 * 1024 * 1024,
  } as UserConfig;
}

/** 返回的 spy 记录落到宿主的字段：函数式 patch 按写入时宿主的最新值 `latest` 求值。 */
function stubStore(config: UserConfig, latest: UserConfig = config) {
  const saved = vi.fn<(fields: Partial<UserConfig>) => void>();
  const saveConfig = vi.fn(async (patch: UserConfigPatch) => {
    saved(typeof patch === "function" ? patch(latest) : patch);
  });
  useConfigStore.setState({ config, loadConfig: vi.fn(), saveConfig } as never);
  return saved;
}

function editor() {
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}

const BUILTIN_BASE_HINT = "当前基底：系统默认，你的补充会附加在它之后。";
const ENTERPRISE_BASE_HINT = "当前基底：企业模板，你的补充会附加在它之后。";

/** 企业基底到达后这句提示会从"系统默认"变成"企业模板"，用它作确定信号。 */
function enterpriseBaselineApplied() {
  return waitFor(() => expect(screen.getByText(ENTERPRISE_BASE_HINT)).toBeInTheDocument());
}

describe("PromptOverrideSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    sidecarFetchMock.mockReset().mockResolvedValue(BUILTIN_BASELINES);
    harness.enabled = true;
  });

  it("L11：编排关闭时「复杂任务」页签标未生效，选中后提示补充暂不生效、仍可编辑", async () => {
    harness.enabled = false;
    stubStore(baseConfig());
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);

    expect(screen.queryByText(/编排已关闭/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "复杂任务（未生效）" }));
    expect(screen.getByText(/编排已关闭/)).toBeInTheDocument();
    expect(editor()).not.toBeDisabled();
  });

  it("编排开着时「复杂任务」页签不带标记", () => {
    stubStore(baseConfig());
    render(<PromptOverrideSection onError={vi.fn()} />);
    expect(screen.getByRole("button", { name: "复杂任务" })).toBeInTheDocument();
  });

  it("没有补充时编辑框是空的，只说明基底属于哪一层", async () => {
    // 不预填基底：基底不可编辑，预填只会让人误以为改动它有效。
    stubStore(baseConfig());
    render(<PromptOverrideSection onError={vi.fn()} />);

    await waitFor(() => expect(screen.getByText(BUILTIN_BASE_HINT)).toBeInTheDocument());
    expect(editor()).toHaveValue("");
  });

  it("已有补充时展示自己写的那一段", async () => {
    stubStore(baseConfig([MY_ADDITION]));
    render(<PromptOverrideSection onError={vi.fn()} />);

    await waitFor(() => expect(editor()).toHaveValue("我的补充"));
  });

  it("切换管线时载入该管线自己的补充", async () => {
    stubStore(baseConfig([MY_ADDITION, CHAT_ADDITION]));
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(editor()).toHaveValue("我的补充"));

    await user.click(screen.getByRole("button", { name: "聊天" }));

    await waitFor(() => expect(editor()).toHaveValue("聊天补充"));
  });

  it("企业模板到位后基底提示指向企业模板，不动用户写的补充", async () => {
    sidecarFetchMock.mockResolvedValue(ENTERPRISE_BASELINES);
    stubStore(baseConfig([MY_ADDITION]));
    render(<PromptOverrideSection onError={vi.fn()} />);

    await enterpriseBaselineApplied();
    expect(editor()).toHaveValue("我的补充");
  });

  it("保存把内容写成该管线的追加记录，以写入时的最新列表为底", async () => {
    // 渲染时的快照还没有 chat 补充，宿主上已经有了（另一窗口 / 并发写入），不能被盖掉。
    const saveConfig = stubStore(baseConfig(), baseConfig([CHAT_ADDITION]));
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(BUILTIN_BASE_HINT)).toBeInTheDocument());

    fireEvent.change(editor(), { target: { value: "回答先给结论" } });
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith({
        promptOverrides: [
          CHAT_ADDITION,
          expect.objectContaining({ pipeline: "agent", content: "回答先给结论" }),
        ],
      }),
    );
  });

  it("编辑框里 Ctrl+Enter 等于保存条的「保存」，下方显示字节数 / 64K", async () => {
    const saveConfig = stubStore(baseConfig());
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(BUILTIN_BASE_HINT)).toBeInTheDocument());

    fireEvent.change(editor(), { target: { value: "先给结论" } });
    expect(screen.getByTestId("text-limit-count")).toHaveTextContent("12 / 65536 字节");
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith({
        promptOverrides: [expect.objectContaining({ pipeline: "agent", content: "先给结论" })],
      }),
    );
  });

  it("清空后保存即移除记录，不写入空补充", async () => {
    const saveConfig = stubStore(baseConfig([MY_ADDITION]));
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(editor()).toHaveValue("我的补充"));

    fireEvent.change(editor(), { target: { value: "   " } });
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ promptOverrides: [] })),
    );
  });

  it("X2：改动后底部提示未保存，撤销回到已保存内容且不写盘", async () => {
    const saveConfig = stubStore(baseConfig([MY_ADDITION]));
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(editor()).toHaveValue("我的补充"));
    expect(screen.queryByText("有未保存的修改")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();

    fireEvent.change(editor(), { target: { value: "改了一半" } });
    expect(screen.getByText("有未保存的修改")).toBeInTheDocument();
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);

    await user.click(screen.getByRole("button", { name: "撤销" }));
    expect(editor()).toHaveValue("我的补充");
    expect(screen.queryByText("有未保存的修改")).not.toBeInTheDocument();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it("清除我的补充会删掉记录并清空编辑框", async () => {
    const saveConfig = stubStore(baseConfig([MY_ADDITION]));
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(editor()).toHaveValue("我的补充"));

    await user.click(screen.getByRole("button", { name: "清除我的补充" }));

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ promptOverrides: [] })),
    );
    expect(editor()).toHaveValue("");
  });

  it("基底晚到不覆盖用户已经输入的内容", async () => {
    let resolveBaselines: (value: unknown) => void = () => {};
    sidecarFetchMock.mockReturnValue(
      new Promise((resolve) => {
        resolveBaselines = resolve;
      }),
    );
    stubStore(baseConfig([MY_ADDITION]));
    render(<PromptOverrideSection onError={vi.fn()} />);

    fireEvent.change(editor(), { target: { value: "抢先输入的内容" } });
    resolveBaselines(ENTERPRISE_BASELINES);

    await enterpriseBaselineApplied();
    expect(editor()).toHaveValue("抢先输入的内容");
  });

  it("展示基底、补充与完整提示词的字符数对比", async () => {
    stubStore(baseConfig([MY_ADDITION]));
    render(<PromptOverrideSection onError={vi.fn()} />);

    await waitFor(() =>
      expect(
        screen.getByText(
          `role 基底 ${BUILTIN_AGENT.length} 字符 · 你的补充 ${MY_ADDITION.content.length} 字符 · 完整提示词 ${AGENT_FULL_PROMPT.length} 字符。`,
        ),
      ).toBeInTheDocument(),
    );
  });

  it("保存后重取预览，否则用户看不到自己刚写的补充", async () => {
    stubStore(baseConfig());
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(sidecarFetchMock).toHaveBeenCalledTimes(1));

    fireEvent.change(editor(), { target: { value: "回答先给结论" } });
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(sidecarFetchMock).toHaveBeenCalledTimes(2));
  });

  it("完整提示词默认收起，展开后显示 role 之外的段落", async () => {
    stubStore(baseConfig());
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(BUILTIN_BASE_HINT)).toBeInTheDocument());

    expect(screen.queryByText(new RegExp(UNEDITABLE_SECTION))).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "展开预览" }));

    expect(screen.getByText(new RegExp(UNEDITABLE_SECTION))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起预览" }));
    expect(screen.queryByText(new RegExp(UNEDITABLE_SECTION))).not.toBeInTheDocument();
  });

  it("基底拉取失败时上报错误但仍允许写补充", async () => {
    sidecarFetchMock.mockRejectedValue(new Error("sidecar down"));
    const saveConfig = stubStore(baseConfig());
    const onError = vi.fn();
    const user = userEvent.setup();
    render(<PromptOverrideSection onError={onError} />);

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("sidecar down")),
    );

    fireEvent.change(editor(), { target: { value: "离线也能写" } });
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          promptOverrides: [expect.objectContaining({ content: "离线也能写" })],
        }),
      ),
    );
  });
});
