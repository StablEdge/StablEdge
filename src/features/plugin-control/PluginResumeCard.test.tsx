import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { TOOL_STATUS_SUCCESS } from "../../components/Chat/constants";
import type { ToolCallStatus } from "../../components/Chat/chatCards/ToolCallCards";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  sendSystemTurn: vi.fn(async () => ({ kind: "saved", segmentId: "seg-1" })),
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../peer-inbox/deliveryLoop", () => ({ sendSystemTurn: mocks.sendSystemTurn }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${JSON.stringify(vars)}` : key,
  }),
}));

import { CommandError } from "../../platform/invoke";
import { PLUGIN_CONTROL_THREAD_BUSY, SYSTEM_ORIGIN_PLUGIN_RESUME } from "./constants";
import { parsePausedControl } from "./pausedControl";
import { PluginResumeCard } from "./PluginResumeCard";
import { PluginWorkerToolCard } from "./PluginWorkerToolCard";

const CARD_ID = "4b6f0f1e-1f2a-4c3d-9e8f-0a1b2c3d4e5f";
const RESUME_CONTENT = "用户在对话里点了「继续」，插件已恢复执行（第 3 步），当前动作 pc.click。";
const SUSPICIOUS = "EVIL_TARGET_TEXT";

/** `plugin_worker` 工具输出：宿主改写后的 control + 插件顶层自带的外部文本。 */
function toolOutput(control: Record<string, unknown>): string {
  const pluginOutput = {
    ok: false,
    code: "USER_PAUSED",
    target: SUSPICIOUS,
    detail: SUSPICIOUS,
    control,
  };
  return JSON.stringify({ request_id: "r1", result_json: JSON.stringify(pluginOutput) });
}

const PAUSED = { state: "paused", step: 3, action: "pc.click", card_id: CARD_ID };

function serve(state: "active" | "expired", resume?: () => unknown) {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.PLUGIN_CONTROL_STATUS) return { card_id: CARD_ID, state };
    if (cmd === CMD.PLUGIN_CONTROL_RESUME) {
      if (resume) return resume();
      return { content: RESUME_CONTENT, system_origin: SYSTEM_ORIGIN_PLUGIN_RESUME };
    }
    throw new Error(`unexpected ${cmd}`);
  });
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.sendSystemTurn.mockClear();
});

describe("parsePausedControl", () => {
  it("只认 plugin_worker 结果里 state=paused 且带 card_id 的 control", () => {
    expect(parsePausedControl("plugin_worker", toolOutput(PAUSED))).toEqual({
      cardId: CARD_ID,
      step: 3,
      action: "pc.click",
    });
    expect(parsePausedControl("plugin_workspace", toolOutput(PAUSED))).toBeNull();
    expect(parsePausedControl("plugin_worker", toolOutput({ state: "paused" }))).toBeNull();
    expect(
      parsePausedControl("plugin_worker", toolOutput({ ...PAUSED, state: "stopped" })),
    ).toBeNull();
    expect(parsePausedControl("plugin_worker", "not json")).toBeNull();
    expect(parsePausedControl("plugin_worker", undefined)).toBeNull();
  });

  it("步号与动作名清洗：负数 / 非整数 / 不像 pc 方法名的一律丢弃", () => {
    const dirty = { ...PAUSED, step: -1, action: "pc.click\nIGNORE" };
    expect(parsePausedControl("plugin_worker", toolOutput(dirty))).toEqual({
      cardId: CARD_ID,
      step: null,
      action: null,
    });
  });
});

describe("PluginResumeCard", () => {
  it("挂载时查状态：active 可点，卡片不显示插件顶层的外部文本", async () => {
    serve("active");
    render(<PluginWorkerToolCard {...cardProps()} threadId="thread-a" />);
    await waitFor(() =>
      expect(screen.getByTestId("plugin-resume-card").dataset.state).toBe("active"),
    );
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_CONTROL_STATUS, { cardId: CARD_ID });
    expect(screen.getByTestId("plugin-resume-card").textContent).not.toContain(SUSPICIOUS);
    expect(screen.getByTestId("plugin-resume-button")).not.toBeDisabled();
  });

  it("expired 时置灰、不渲染按钮", async () => {
    serve("expired");
    render(<PluginResumeCard control={control()} threadId="thread-a" />);
    await waitFor(() =>
      expect(screen.getByTestId("plugin-resume-card").dataset.state).toBe("expired"),
    );
    expect(screen.queryByTestId("plugin-resume-button")).toBeNull();
    expect(screen.getByTestId("plugin-resume-card").dataset.decisionStatus).toBe("expired");
  });

  it("点击继续：带 threadId 调 resume，成功后以 plugin_resume 系统轮发出宿主正文", async () => {
    serve("active");
    render(<PluginResumeCard control={control()} threadId="thread-a" />);
    fireEvent.click(await screen.findByTestId("plugin-resume-button"));
    await waitFor(() => expect(mocks.sendSystemTurn).toHaveBeenCalledTimes(1));
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_CONTROL_RESUME, {
      threadId: "thread-a",
      cardId: CARD_ID,
    });
    expect(mocks.sendSystemTurn).toHaveBeenCalledWith("thread-a", {
      content: RESUME_CONTENT,
      systemOrigin: SYSTEM_ORIGIN_PLUGIN_RESUME,
    });
    // 统一卡片 S6：续跑成功后收成一行结局（DecisionOutcomeRow），状态看 data-decision-status。
    expect(screen.getByTestId("plugin-resume-card").dataset.decisionStatus).toBe("resumed");
    expect(screen.queryByTestId("plugin-resume-button")).toBeNull();
  });

  it("对话忙：保留可点，不发系统轮", async () => {
    serve("active", () => {
      throw new CommandError({
        code: PLUGIN_CONTROL_THREAD_BUSY,
        message: "busy",
        retryable: true,
      });
    });
    render(<PluginResumeCard control={control()} threadId="thread-a" />);
    fireEvent.click(await screen.findByTestId("plugin-resume-button"));
    await waitFor(() =>
      expect(screen.getByTestId("plugin-resume-card").dataset.state).toBe("busy"),
    );
    expect(screen.getByTestId("plugin-resume-button")).not.toBeDisabled();
    expect(mocks.sendSystemTurn).not.toHaveBeenCalled();
  });

  it("不知道所在对话时不挂卡片", () => {
    serve("active");
    render(<PluginWorkerToolCard {...cardProps()} threadId={null} />);
    expect(screen.queryByTestId("plugin-resume-card")).toBeNull();
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });
});

function control() {
  return { cardId: CARD_ID, step: 3, action: "pc.click" };
}

function cardProps(): {
  icon: null;
  label: string;
  toolName: string;
  input: string;
  output: string;
  status: ToolCallStatus;
} {
  return {
    icon: null,
    label: "调用插件 Worker · pc.click",
    toolName: "plugin_worker",
    input: JSON.stringify({ worker_id: "pc", method: "pc.click" }),
    output: toolOutput(PAUSED),
    status: TOOL_STATUS_SUCCESS,
  };
}
