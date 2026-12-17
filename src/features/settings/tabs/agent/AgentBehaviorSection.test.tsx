import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n, initI18n } from "../../../../i18n";

const { fetchMock, patchMock, globalSetMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  patchMock: vi.fn(),
  globalSetMock: vi.fn(),
}));

vi.mock("../../../../api/threadSafety", () => ({
  setGlobalSafety: (enabled: boolean) => globalSetMock(enabled),
  getThreadSafetySnapshot: vi.fn(async () => ({
    revision: 1,
    global_level: "confirm",
    entries: [],
  })),
  importThreadSafety: vi.fn(),
  setThreadSafety: vi.fn(),
}));

vi.mock("./generalSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./generalSettings")>()),
  fetchAgentGeneralSettings: () => fetchMock(),
  patchAgentGeneralSettings: (patch: unknown) => patchMock(patch),
}));

import { act } from "@testing-library/react";
import { useThreadSafetyStore } from "../../../../stores/threadSafetyStore";
import { AgentBehaviorSection } from "./AgentBehaviorSection";

const SNAPSHOT = {
  agent_safety_confirmation_enabled: true,
  approval_timeout_seconds: 120,
  harness_enabled: true,
  lite_granular_todos_enabled: false,
  max_iterations: 0,
};

describe("AgentBehaviorSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    fetchMock.mockReset().mockResolvedValue(SNAPSHOT);
    patchMock.mockReset().mockImplementation(async (patch) => ({ ...SNAPSHOT, ...patch }));
    globalSetMock.mockReset().mockResolvedValue({ level: "auto_allow" });
    useThreadSafetyStore.getState().reset();
    useThreadSafetyStore.setState({ loaded: true, globalLevel: "confirm" });
  });

  it("安全确认开关只调宿主 thread_safety_global_set，值随镜像变化（契约 §7.11）", async () => {
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={vi.fn()} />);

    const toggle = await screen.findByRole("switch", { name: "执行前确认" });
    await user.click(toggle);

    await waitFor(() => expect(globalSetMock).toHaveBeenCalledWith(false));
    expect(patchMock).not.toHaveBeenCalled();
    // 不做乐观更新：事件到达前仍是打开
    expect(toggle).toHaveAttribute("aria-checked", "true");
    act(() => useThreadSafetyStore.setState({ globalLevel: "auto_allow", revision: 2 }));
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("其他入口（菜单开关、手机）改了全局，设置页随镜像联动", async () => {
    render(<AgentBehaviorSection onError={vi.fn()} />);
    const toggle = await screen.findByRole("switch", { name: "执行前确认" });
    act(() => useThreadSafetyStore.setState({ globalLevel: "auto_allow", revision: 3 }));
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("确认卡等待秒数只在失焦时提交，并夹取到合法区间", async () => {
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={vi.fn()} />);

    const input = await screen.findByRole("spinbutton", { name: "等待秒数" });
    await user.clear(input);
    await user.type(input, "500");
    expect(patchMock).not.toHaveBeenCalled();

    await user.tab();
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith({ approval_timeout_seconds: 360 }));
  });

  it("持久化 Harness 开关", async () => {
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={vi.fn()} />);

    await user.click(await screen.findByRole("switch", { name: "复杂任务编排" }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledWith({ harness_enabled: false }));
  });

  it("持久化细粒度待办开关", async () => {
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={vi.fn()} />);

    await user.click(await screen.findByRole("switch", { name: "细粒度待办" }));

    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith({ lite_granular_todos_enabled: true }),
    );
  });

  it("迭代上限只在失焦时提交，并夹取到合法区间", async () => {
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={vi.fn()} />);

    const input = await screen.findByRole("spinbutton", { name: "单轮最大迭代次数" });
    await user.clear(input);
    await user.type(input, "9999");
    expect(patchMock).not.toHaveBeenCalled();

    await user.tab();
    await waitFor(() => expect(patchMock).toHaveBeenCalledWith({ max_iterations: 999 }));
  });

  it("读取失败时回落宿主默认值，不把开关显示成关闭", async () => {
    fetchMock.mockRejectedValue(new Error("sidecar down"));
    render(<AgentBehaviorSection onError={vi.fn()} />);

    const toggle = await screen.findByRole("switch", { name: "执行前确认" });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  });

  it("scope 未推送时就地说明原因，而不是让开关看起来点不动", async () => {
    globalSetMock.mockRejectedValue(
      new Error("SCOPE_NOT_PUSHED: user_root required to persist general settings"),
    );
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={vi.fn()} />);

    await user.click(await screen.findByRole("switch", { name: "执行前确认" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("改动未保存");
    expect(alert.textContent).not.toContain("SCOPE_NOT_PUSHED");
  });

  it("保存失败经 onError 上报", async () => {
    globalSetMock.mockRejectedValue(new Error("boom"));
    const onError = vi.fn();
    const user = userEvent.setup();
    render(<AgentBehaviorSection onError={onError} />);

    await user.click(await screen.findByRole("switch", { name: "执行前确认" }));

    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("boom")));
  });

  it("part=safety 只有执行前确认与确认卡等待时长，关闭时仍给警告", async () => {
    useThreadSafetyStore.setState({ loaded: true, globalLevel: "auto_allow" });
    render(<AgentBehaviorSection part="safety" onError={vi.fn()} />);
    expect(await screen.findByRole("switch", { name: "执行前确认" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "等待秒数" })).toBeTruthy();
    expect(screen.getByText("确认卡等待时长")).toBeTruthy();
    expect(screen.getByTestId("card-timeout-summary")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "复杂任务编排" })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: "单轮最大迭代次数" })).toBeNull();
    expect(screen.getByText(i18n.t("settings:agent.safety.warning"))).toBeTruthy();
  });

  it("执行前确认开着时不显示警告，说明只有一句、不再拼「同步」注记", async () => {
    render(<AgentBehaviorSection part="safety" onError={vi.fn()} />);
    await screen.findByRole("switch", { name: "执行前确认" });
    expect(screen.getByText("改文件、用 Skill、跑命令前先问你。")).toBeTruthy();
    expect(document.body.textContent).not.toContain("同步");
    expect(document.body.textContent).not.toContain(i18n.t("settings:agent.safety.warning"));
  });

  it("秒数和「按类别…」同在一行，弹窗里的秒数就是这一行的值", async () => {
    const user = userEvent.setup();
    render(<AgentBehaviorSection part="safety" onError={vi.fn()} />);
    const seconds = await screen.findByRole("spinbutton", { name: "等待秒数" });
    const configure = await screen.findByRole("button", { name: "按类别…" });
    expect(
      seconds.compareDocumentPosition(configure) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await waitFor(() => expect(configure).toBeEnabled());
    await user.click(configure);
    expect(within(screen.getByRole("dialog")).getByText(/120 秒后自动取消/)).toBeTruthy();
  });

  it("safetyRows 接在确认卡等待时长后、同一张列表里；runtime 页不渲染", async () => {
    const extra = <div data-testid="extra-row" />;
    const { unmount } = render(
      <AgentBehaviorSection part="safety" onError={vi.fn()} safetyRows={extra} />,
    );
    const row = await screen.findByTestId("extra-row");
    const list = screen.getByTestId("card-timeout-summary").closest("section")?.lastElementChild;
    expect(row.parentElement).toBe(list);
    unmount();
    render(<AgentBehaviorSection part="runtime" onError={vi.fn()} safetyRows={extra} />);
    await screen.findByRole("switch", { name: "复杂任务编排" });
    expect(screen.queryByTestId("extra-row")).toBeNull();
  });

  it("part=runtime 只有编排、Todo、迭代与并发，不带执行前确认、确认卡等待时长与警告", async () => {
    useThreadSafetyStore.setState({ loaded: true, globalLevel: "auto_allow" });
    render(<AgentBehaviorSection part="runtime" onError={vi.fn()} />);
    expect(await screen.findByRole("switch", { name: "复杂任务编排" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "细粒度待办" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "单轮最大迭代次数" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "子代理并发上限" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "执行前确认" })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: "等待秒数" })).toBeNull();
    expect(screen.queryByText("确认卡等待时长")).toBeNull();
    expect(screen.queryByTestId("card-timeout-summary")).toBeNull();
    expect(document.body.textContent).not.toContain(i18n.t("settings:agent.safety.warning"));
  });

  it("拆页后不挂小节标题（页头已是页名，12-01），整节仍是「运行行为」", async () => {
    const { unmount } = render(<AgentBehaviorSection part="safety" onError={vi.fn()} />);
    await screen.findByRole("switch", { name: "执行前确认" });
    expect(screen.queryByRole("heading")).toBeNull();
    unmount();

    const runtime = render(<AgentBehaviorSection part="runtime" onError={vi.fn()} />);
    await screen.findByRole("switch", { name: "复杂任务编排" });
    expect(screen.queryByRole("heading")).toBeNull();
    runtime.unmount();

    render(<AgentBehaviorSection onError={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "运行行为" })).toBeTruthy();
  });
});
