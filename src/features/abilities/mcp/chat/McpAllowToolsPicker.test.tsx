import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpToolView } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { McpAllowToolsPicker } from "./McpAllowToolsPicker";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));

const tool = (name: string, annotations: Record<string, boolean> = {}): McpToolView => ({
  name,
  canonicalName: `mcp__blender__${name}`,
  title: null,
  description: `${name} 说明`,
  annotations,
  state: "accepted",
  approvalState: "ask",
  enabled: true,
  previous: null,
  current: {},
});

const MIXED = [tool("get_scene_info", { readOnlyHint: true }), tool("look"), tool("run_code")];
const UNDECLARED = Array.from({ length: 8 }, (_, i) => tool(`t${i}`));

const called = (cmd: string) => invoke.mock.calls.filter(([name]) => name === cmd);

function renderPicker(tools: McpToolView[], onLater = vi.fn(), onSaved = vi.fn()) {
  render(
    <McpAllowToolsPicker
      serverId="srv-b"
      serverName="blender"
      tools={tools}
      onLater={onLater}
      onSaved={onSaved}
      trailing={<span>link</span>}
    />,
  );
  return { onLater, onSaved };
}

describe("安装卡 ③b：选择免确认的工具", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === CMD.MCP_LIST_TOOLS ? MIXED : 1),
    );
  });

  it("默认每次都问：保存不可点，以后再说交回上层", () => {
    const { onLater } = renderPicker(MIXED);
    expect(screen.getByText("已启用 · 3 个工具")).toBeTruthy();
    const ask = screen.getByRole("radio", { name: /每次都问/ }) as HTMLInputElement;
    const save = screen.getByRole("button", { name: "保存（放行 0 个）" }) as HTMLButtonElement;
    expect(ask.checked).toBe(true);
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "以后再说" }));
    expect(onLater).toHaveBeenCalledTimes(1);
  });

  it("只放行勾选的：默认勾只读工具，保存写工具规则并回读工具列表", async () => {
    const { onSaved } = renderPicker(MIXED);
    fireEvent.click(screen.getByRole("radio", { name: /只放行我勾选的工具/ }));
    expect(screen.getByText("已选 1 / 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 look" }));
    fireEvent.click(screen.getByRole("button", { name: "保存（放行 2 个）" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(MIXED));
    expect(called(CMD.MCP_ALLOW_TOOLS)[0][1]).toMatchObject({
      serverId: "srv-b",
      tools: ["get_scene_info", "look"],
    });
    expect(await screen.findByText(/已保存：2 个工具以后直接运行/)).toBeTruthy();
  });

  it("快捷：全选 / 全不选 / 只勾只读", () => {
    renderPicker(MIXED);
    fireEvent.click(screen.getByRole("radio", { name: /只放行我勾选的工具/ }));
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    expect(screen.getByText("已选 3 / 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "全不选" }));
    expect(screen.getByText("已选 0 / 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "只勾只读工具" }));
    expect(screen.getByText("已选 1 / 3")).toBeTruthy();
  });

  it("全部工具要再确认一次，确认后只写现有工具各一条", async () => {
    renderPicker(MIXED);
    fireEvent.click(screen.getByRole("radio", { name: /信任 blender 的全部工具/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存（放行 3 个）" }));
    expect(called(CMD.MCP_ALLOW_TOOLS)).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toContain("以后新增的工具不包括在内");
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存（放行 3 个）" }));
    fireEvent.click(screen.getByRole("button", { name: "确认放行全部 3 个" }));
    await waitFor(() => expect(called(CMD.MCP_ALLOW_TOOLS)).toHaveLength(1));
    expect(called(CMD.MCP_ALLOW_TOOLS)[0][1]).toMatchObject({
      tools: ["get_scene_info", "look", "run_code"],
    });
  });

  it("都没声明只读时给规范说明；多出的行收起，点展开再显示", () => {
    renderPicker(UNDECLARED);
    fireEvent.click(screen.getByRole("radio", { name: /只放行我勾选的工具/ }));
    expect(screen.getByText(/都没有声明只读/)).toBeTruthy();
    expect(screen.getAllByTestId("mcp-allow-row")).toHaveLength(6);
    expect(screen.getByText(/另外 2 个/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(screen.getAllByTestId("mcp-allow-row")).toHaveLength(8);
    expect(screen.getAllByText("未声明")).toHaveLength(8);
  });

  it("写规则失败时在卡内显示原因，不算保存", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === CMD.MCP_ALLOW_TOOLS ? Promise.reject(new Error("boom")) : Promise.resolve(MIXED),
    );
    const { onSaved } = renderPicker(MIXED);
    fireEvent.click(screen.getByRole("radio", { name: /只放行我勾选的工具/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存（放行 1 个）" }));
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
    expect(onSaved).not.toHaveBeenCalled();
  });
});
