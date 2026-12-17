/**
 * L6：「子代理工作区」和「Skill 脚本沙箱联网」名字里都带沙箱，管的却是两回事；「子代理工作区」
 * 顶部放一行指路，反向那条 12-01 按「同一句话只说一次」删了。
 * 各小节换成占位，只锁指路文案和点了跳到哪一页。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";

const emitUiEvent = vi.hoisted(() =>
  vi.fn((_event: string, _payload: unknown) => Promise.resolve()),
);

vi.mock("../../../../platform/emit", () => ({ emitUiEvent }));
vi.mock("./AgentBehaviorSection", () => ({ AgentBehaviorSection: () => null }));
vi.mock("./DispatchRulesSection", () => ({ DispatchRulesSection: () => null }));
vi.mock("./FileScopeSection", () => ({ FileScopeRows: () => null, FileScopeWarning: () => null }));
vi.mock("./WebResearchSection", () => ({ WebResearchSection: () => null }));
vi.mock("./SandboxNetworkSection", () => ({
  SandboxNetworkSection: () => <div>network-stub</div>,
}));
vi.mock("../../../subagent-branches/SubagentSandboxSection", () => ({
  SubagentSandboxSection: () => <div>sandbox-stub</div>,
}));

import { AgentSandboxPage, SandboxNetworkPage } from "./AgentTab";

describe("AgentTab · 两个沙箱页互链", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    emitUiEvent.mockClear();
  });

  it("子代理工作区顶部指向 Skill 脚本沙箱联网", async () => {
    render(<AgentSandboxPage />);
    expect(screen.getByText(/要让 Skill 脚本联网/)).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "高级与诊断 › Skill 脚本沙箱联网" }));
    expect(emitUiEvent).toHaveBeenCalledWith(expect.anything(), {
      tab: "advanced.sandboxNetwork",
    });
    expect(screen.getByText("sandbox-stub")).toBeTruthy();
  });

  it("Skill 脚本沙箱联网顶部不再指回子代理工作区（12-01 同一句话只说一次）", () => {
    render(<SandboxNetworkPage />);
    expect(screen.queryByRole("button", { name: "模型与 Agent › 子代理工作区" })).toBeNull();
    expect(emitUiEvent).not.toHaveBeenCalled();
    expect(screen.getByText("network-stub")).toBeTruthy();
  });
});
