// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PowerPack } from "../../../../platform/powerPack";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { CAPABILITY_REASON } from "../ref/constants";

const mocks = vi.hoisted(() => ({
  catalog: {
    allItems: [] as CapabilityItem[],
    toolsByServer: {} as Record<string, CapabilityItem[]>,
    localToolsAllowed: true,
    loadingTools: new Set<string>(),
    loadTools: vi.fn(),
  },
  insert: vi.fn(),
  insertChip: vi.fn(),
  packs: [] as PowerPack[],
  openCapabilityRef: vi.fn(),
  openAbilityDomain: vi.fn(),
  openWorkspace: vi.fn(),
  insertAfterOpen: vi.fn(),
  restoreCaret: vi.fn(),
}));

vi.mock("../composer/capabilityWorkspaceOpen", () => ({
  openPluginWorkspaceForMention: mocks.openWorkspace,
  insertCapabilityAfterOpen: mocks.insertAfterOpen,
  restoreTriggerCaret: mocks.restoreCaret,
  captureTriggerCaret: () => null,
}));
vi.mock("../catalog/useCapabilityCatalog", () => ({ useCapabilityCatalog: () => mocks.catalog }));
vi.mock("../ref/capabilityInsert", () => ({
  insertCapabilityAtTrigger: mocks.insert,
  insertChipAtTrigger: mocks.insertChip,
}));
vi.mock("../../power-pack/powerPackStore", () => ({ usePowerPacks: () => mocks.packs }));
vi.mock("../../chips/chatChipOpeners", () => ({
  openCapabilityRef: mocks.openCapabilityRef,
  openAbilityDomain: mocks.openAbilityDomain,
}));
vi.mock("../../../../components/Chat/skillPins", () => ({
  useSkillPins: () => ({ pinned: new Set<string>(), toggle: vi.fn() }),
}));

import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { useCapabilityMenu, type UseCapabilityMenuParams } from "./useCapabilityMenu";

const SERVER: CapabilityItem = {
  ref: { kind: "mcp_server", title: "github", target: "github" },
  description: "",
  reason: null,
  notice: null,
  serverId: "srv-1",
};
const TOOL: CapabilityItem = {
  ref: { kind: "mcp_tool", title: "create_issue", target: "mcp__github__create_issue" },
  description: "",
  reason: null,
  notice: null,
  serverId: "srv-1",
};
const OFF_CLI: CapabilityItem = {
  ref: { kind: "cli", title: "gh", target: "gh" },
  description: "",
  reason: CAPABILITY_REASON.CLI_NOT_FOUND,
  notice: null,
};

function key(name: string) {
  const preventDefault = vi.fn();
  return {
    event: { key: name, preventDefault } as unknown as KeyboardEvent<HTMLElement>,
    preventDefault,
  };
}

function setup(overrides: Partial<UseCapabilityMenuParams> = {}) {
  const editable = document.createElement("div");
  const params: UseCapabilityMenuParams = {
    open: true,
    query: "",
    skills: [{ name: "pdf", description: "", enabled: true }],
    threadId: "t1",
    chatMode: "agent",
    editableRef: { current: editable },
    onPickSkill: vi.fn(),
    onClose: vi.fn(),
    onMutate: vi.fn(),
    ...overrides,
  };
  const hook = renderHook((props: UseCapabilityMenuParams) => useCapabilityMenu(props), {
    initialProps: params,
  });
  const press = (name: string) => {
    const { event, preventDefault } = key(name);
    let handled = false;
    act(() => {
      handled = hook.result.current.handleKey(event);
    });
    return { handled, prevented: preventDefault.mock.calls.length > 0 };
  };
  return { ...hook, params, editable, press };
}

beforeEach(() => {
  mocks.catalog.allItems = [SERVER, OFF_CLI];
  mocks.catalog.toolsByServer = {};
  mocks.catalog.localToolsAllowed = true;
  mocks.catalog.loadTools.mockClear();
  mocks.insert.mockClear();
  mocks.insertChip.mockClear();
  mocks.packs = [];
  mocks.openCapabilityRef.mockClear();
  mocks.openAbilityDomain.mockClear();
  mocks.openWorkspace.mockReset();
  mocks.insertAfterOpen.mockClear();
  mocks.restoreCaret.mockClear();
});

const WORKSPACE = { pluginId: "demo.ws" } as unknown as AvailablePluginWorkspace;
const WS_PLUGIN: CapabilityItem = {
  ref: { kind: "plugin", title: "白板", target: "demo.ws" },
  description: "",
  reason: null,
  notice: null,
  active: false,
  pluginAccess: "workspace",
  workspace: WORKSPACE,
};

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("useCapabilityMenu 功力包", () => {
  it("功力包排在最前，回车插入包包裹并关菜单", () => {
    mocks.packs = [
      {
        packId: "p-week",
        name: "写周报",
        icon: null,
        description: "",
        version: 1,
        source: "user",
        sourceRef: null,
        isPrivate: false,
        pinned: false,
        createdAt: 0,
        updatedAt: 0,
        members: [{ kind: "skill", target: "pdf", title: "pdf", installHint: null }],
      },
    ];
    const { params, editable, press } = setup();
    expect(press("Enter").handled).toBe(true);
    expect(mocks.insertChip).toHaveBeenCalledTimes(1);
    expect(mocks.insertChip.mock.calls[0][0]).toBe(editable);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(params.onPickSkill).not.toHaveBeenCalled();
    expect(params.onClose).toHaveBeenCalled();
    expect(params.onMutate).toHaveBeenCalled();
  });
});

describe("useCapabilityMenu 键盘", () => {
  it("↑↓ 在可选行之间移动并夹在两端", () => {
    const { result, press } = setup();
    expect(result.current.selectable).toHaveLength(3);
    expect(press("ArrowUp").handled).toBe(true);
    expect(result.current.activeIdx).toBe(0);
    press("ArrowDown");
    press("ArrowDown");
    press("ArrowDown");
    expect(result.current.activeIdx).toBe(2);
  });

  it("Enter 在技能行上交给技能插入，在可用能力上插入包裹并关闭", () => {
    const { params, editable, press } = setup();
    expect(press("Enter")).toEqual({ handled: true, prevented: true });
    expect(params.onPickSkill).toHaveBeenCalledWith("pdf");
    press("ArrowDown");
    press("Enter");
    expect(mocks.insert).toHaveBeenCalledWith(editable, SERVER.ref);
    expect(params.onClose).toHaveBeenCalled();
    expect(params.onMutate).toHaveBeenCalled();
  });

  it("Enter 在不可用的行上不插入，跳去能力页处理", () => {
    const { press } = setup();
    press("ArrowDown");
    press("ArrowDown");
    press("Enter");
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.openCapabilityRef).toHaveBeenCalledWith(OFF_CLI.ref);
  });

  it("没有可选行时 Enter 不拦（照常发送），Esc 关闭", () => {
    mocks.catalog.allItems = [];
    const { params, press } = setup({ query: "zzz" });
    expect(press("Enter").handled).toBe(false);
    expect(press("Escape").handled).toBe(true);
    expect(params.onClose).toHaveBeenCalled();
  });

  it("→ 展开可用的 MCP 服务器并拉工具，← 在工具行上收起并回到服务器", () => {
    const { result, press, rerender, params } = setup();
    expect(press("ArrowRight").handled).toBe(false);
    press("ArrowDown");
    expect(press("ArrowRight").handled).toBe(true);
    expect(mocks.catalog.loadTools).toHaveBeenCalledWith("srv-1");
    mocks.catalog.toolsByServer = { "srv-1": [TOOL] };
    rerender({ ...params });
    expect(result.current.selectable.map((row) => row.type)).toEqual([
      "item",
      "item",
      "tool",
      "item",
    ]);
    press("ArrowDown");
    expect(result.current.selectable[result.current.activeIdx].type).toBe("tool");
    expect(press("ArrowLeft").handled).toBe(true);
    expect(result.current.activeIdx).toBe(1);
    expect(result.current.selectable.map((row) => row.type)).toEqual(["item", "item", "item"]);
  });

  it("菜单收着时不处理任何键", () => {
    const { press } = setup({ open: false });
    expect(press("ArrowDown").handled).toBe(false);
    expect(press("Escape").handled).toBe(false);
  });
});

describe("useCapabilityMenu 工作区插件与插件状态", () => {
  it("没打开的工作区：先打开（期间标「正在打开」、不接受别的选择），成功后再插入并关闭", async () => {
    mocks.catalog.allItems = [WS_PLUGIN, SERVER];
    const pending = deferred<boolean>();
    mocks.openWorkspace.mockReturnValue(pending.promise);
    const { result, params, editable } = setup({ skills: [] });
    const row = result.current.selectable[0];
    act(() => result.current.pick(row));
    expect(mocks.openWorkspace).toHaveBeenCalledWith(WORKSPACE, expect.any(String));
    expect(result.current.opening).toBe("plugin:demo.ws");
    act(() => result.current.pick(result.current.selectable[1]));
    expect(mocks.insert).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve(true);
      await pending.promise;
    });
    expect(result.current.opening).toBeNull();
    expect(mocks.insertAfterOpen).toHaveBeenCalledWith(editable, null, WS_PLUGIN.ref);
    expect(params.onClose).toHaveBeenCalled();
    expect(params.onMutate).toHaveBeenCalled();
  });

  it("打开失败：不插入、不关菜单，光标回到触发词、重新判断触发词并记下失败的插件名", async () => {
    mocks.catalog.allItems = [WS_PLUGIN];
    mocks.openWorkspace.mockResolvedValue(false);
    const onReopen = vi.fn();
    const { result, params } = setup({ skills: [], onReopen });
    await act(async () => {
      result.current.pick(result.current.selectable[0]);
    });
    expect(mocks.insertAfterOpen).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(params.onClose).not.toHaveBeenCalled();
    expect(mocks.restoreCaret).toHaveBeenCalled();
    expect(onReopen).toHaveBeenCalled();
    expect(result.current.openFailed).toBe("白板");
  });

  it("本对话已打开的工作区直接插入，不再打开", () => {
    mocks.catalog.allItems = [{ ...WS_PLUGIN, active: true }];
    const { result, editable } = setup({ skills: [] });
    act(() => result.current.pick(result.current.selectable[0]));
    expect(mocks.openWorkspace).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledWith(editable, WS_PLUGIN.ref);
  });

  it("「正在启用」的插件选中什么都不做；「启用失败」跳能力页去处理", () => {
    const plugin = (target: string, reason: CapabilityItem["reason"]): CapabilityItem => ({
      ref: { kind: "plugin", title: target, target },
      description: "",
      reason,
      notice: null,
    });
    mocks.catalog.allItems = [
      plugin("demo.going", CAPABILITY_REASON.PLUGIN_ENABLING),
      plugin("demo.broken", CAPABILITY_REASON.PLUGIN_FAILED),
    ];
    const { result, params } = setup({ skills: [] });
    act(() => result.current.pick(result.current.selectable[0]));
    expect(mocks.openCapabilityRef).not.toHaveBeenCalled();
    expect(params.onClose).not.toHaveBeenCalled();
    act(() => result.current.pick(result.current.selectable[1]));
    expect(mocks.openCapabilityRef).toHaveBeenCalledWith(mocks.catalog.allItems[1].ref);
    expect(params.onClose).toHaveBeenCalled();
  });
});

describe("useCapabilityMenu 分类", () => {
  it("过滤词带分类前缀时切到对应 tab，并只按余下的词过滤", () => {
    const { result } = setup({ query: "mcp:git" });
    expect(result.current.tab).toBe("mcp");
    expect(result.current.query).toBe("git");
    expect(result.current.selectable.map((row) => row.type)).toEqual(["item"]);
  });

  it("「其余 N 个」切到该分类", () => {
    mocks.catalog.allItems = ["a", "b", "c", "d", "e"].map((target) => ({
      ref: { kind: "plugin", title: target, target },
      description: "",
      reason: null,
      notice: null,
    }));
    const { result } = setup({ skills: [] });
    const more = result.current.selectable.find((row) => row.type === "more");
    expect(more).toBeDefined();
    act(() => result.current.pick(more));
    expect(result.current.tab).toBe("plugin");
    expect(result.current.selectable).toHaveLength(5);
  });
});
