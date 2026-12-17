// @vitest-environment jsdom

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, type KeyboardEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAutocompleteHandle } from "../../../../components/Chat/useChatAutocomplete";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { CAPABILITY_REASON } from "../ref/constants";

const mocks = vi.hoisted(() => ({
  catalog: {
    allItems: [] as CapabilityItem[],
    toolsByServer: {},
    localToolsAllowed: true,
    loadingTools: new Set<string>(),
    loadTools: vi.fn(),
  },
  insert: vi.fn(),
  openCapabilityRef: vi.fn(),
  openAbilityDomain: vi.fn(),
  openWorkspace: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    // 只把模式名拼在键后，便于断言提示里写出了哪个模式。
    t: (key: string, opts?: { mode?: string; name?: string }) =>
      opts?.mode ? `${key}:${opts.mode}` : opts?.name ? `${key}:${opts.name}` : key,
    i18n: { language: "zh-CN" },
  }),
}));
vi.mock("../composer/capabilityWorkspaceOpen", () => ({
  openPluginWorkspaceForMention: mocks.openWorkspace,
  insertCapabilityAfterOpen: vi.fn(),
  restoreTriggerCaret: vi.fn(),
  captureTriggerCaret: () => null,
}));
vi.mock("../catalog/useCapabilityCatalog", () => ({ useCapabilityCatalog: () => mocks.catalog }));
vi.mock("../ref/capabilityInsert", () => ({
  insertCapabilityAtTrigger: mocks.insert,
  insertChipAtTrigger: vi.fn(),
}));
vi.mock("../../power-pack/powerPackStore", () => ({ usePowerPacks: () => [] }));
vi.mock("../../chips/chatChipOpeners", () => ({
  openCapabilityRef: mocks.openCapabilityRef,
  openAbilityDomain: mocks.openAbilityDomain,
}));
vi.mock("../../../../components/Chat/skillPins", () => ({
  useSkillPins: () => ({ pinned: new Set<string>(), toggle: vi.fn() }),
}));

import type { UiChatMode } from "../../../../entities/chat";
import { usePluginActivationStore } from "../../../plugin-workspace/pluginActivationStore";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { CapabilitySuggestMenu } from "./CapabilitySuggestMenu";
import { dispatchCapabilityMenuKey } from "../composer/composerCapabilityRegistry";

const PLUGIN: CapabilityItem = {
  ref: { kind: "plugin", title: "PPT 助手", target: "demo.ppt" },
  description: "做幻灯片",
  reason: null,
  notice: null,
};
const OFF_CLI: CapabilityItem = {
  ref: { kind: "cli", title: "gh", target: "gh" },
  description: "GitHub CLI",
  reason: CAPABILITY_REASON.CLI_NOT_FOUND,
  notice: null,
};

function renderMenu(
  overrides: Partial<ChatAutocompleteHandle> = {},
  chatMode: UiChatMode = "agent",
) {
  const editable = document.createElement("div");
  document.body.append(editable);
  const editableRef = { current: editable };
  const autocomplete = {
    showSkillMenu: true,
    setShowSkillMenu: vi.fn(),
    skillFilter: "",
    allSkills: [{ name: "pdf", description: "整理 PDF" }],
    insertSkill: vi.fn(),
    skillMenuRef: createRef<HTMLDivElement>(),
    ...overrides,
  } as unknown as ChatAutocompleteHandle;
  const onMutate = vi.fn();
  const view = render(
    <CapabilitySuggestMenu
      autocomplete={autocomplete}
      threadId="t1"
      chatMode={chatMode}
      editableRef={editableRef}
      onMutate={onMutate}
    />,
  );
  const press = (key: string) => {
    let handled = false;
    act(() => {
      handled = dispatchCapabilityMenuKey({
        key,
        currentTarget: editable,
        preventDefault: () => undefined,
      } as unknown as KeyboardEvent<HTMLElement>);
    });
    return handled;
  };
  return { ...view, autocomplete, editable, onMutate, press };
}

beforeEach(() => {
  document.body.replaceChildren();
  mocks.catalog.allItems = [PLUGIN, OFF_CLI];
  mocks.catalog.localToolsAllowed = true;
  mocks.insert.mockClear();
  mocks.openCapabilityRef.mockClear();
  mocks.openAbilityDomain.mockClear();
  mocks.openWorkspace.mockReset();
});

const conversationPlugin = (target: string): CapabilityItem => ({
  ref: { kind: "plugin", title: target, target },
  description: "",
  reason: null,
  notice: null,
  pluginAccess: "conversation",
});
const WS_PLUGIN: CapabilityItem = {
  ref: { kind: "plugin", title: "白板", target: "demo.ws" },
  description: "",
  reason: null,
  notice: null,
  active: false,
  pluginAccess: "workspace",
  workspace: { pluginId: "demo.ws" } as unknown as AvailablePluginWorkspace,
};

function pluginOption(name: string): HTMLElement {
  const options = within(screen.getByTestId("capability-menu-list")).getAllByRole("option");
  const found = options.find((row) => row.textContent?.includes(name));
  if (!found) throw new Error(`no option ${name}`);
  return found;
}

function tagOf(name: string): string | null {
  return pluginOption(name).querySelector("[data-tag]")?.getAttribute("data-tag") ?? null;
}

describe("CapabilitySuggestMenu", () => {
  it("顶部五个分类 tab，按 技能 → 插件 → MCP → CLI 分组；不可用的行置灰并给原因与去处理", () => {
    renderMenu();
    // 全部 + 功力包 + 技能 / 插件 / MCP / CLI
    expect(screen.getAllByRole("tab")).toHaveLength(6);
    const list = screen.getByTestId("capability-menu-list");
    const options = within(list).getAllByRole("option");
    expect(options.map((row) => row.textContent)).toEqual([
      expect.stringContaining("pdf"),
      expect.stringContaining("PPT 助手"),
      expect.stringContaining("gh"),
    ]);
    const off = options[2];
    expect(off.getAttribute("data-off")).toBe("true");
    expect(off).toHaveTextContent("composer.capMenu.reason.cli_not_found");
    expect(off).toHaveTextContent("composer.capMenu.fix.recheck");
    expect(within(list).getByText("composer.capMenu.empty.mcp.text")).toBeTruthy();
  });

  it("档位不给本地能力时 MCP / CLI 组换成模式提示", () => {
    mocks.catalog.localToolsAllowed = false;
    renderMenu();
    const list = screen.getByTestId("capability-menu-list");
    expect(within(list).getAllByText("composer.capMenu.modeNotice")).toHaveLength(2);
    expect(within(list).getAllByRole("option")).toHaveLength(2);
  });

  it("键盘经登记表交给菜单：↓ 移到插件，Enter 插入包裹并关闭菜单", () => {
    const { autocomplete, editable, onMutate, press } = renderMenu();
    expect(press("ArrowDown")).toBe(true);
    const options = within(screen.getByTestId("capability-menu-list")).getAllByRole("option");
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    expect(press("Enter")).toBe(true);
    expect(mocks.insert).toHaveBeenCalledWith(editable, PLUGIN.ref);
    expect(autocomplete.setShowSkillMenu).toHaveBeenCalledWith(false);
    expect(onMutate).toHaveBeenCalled();
  });

  it("点击行同样插入；点「去处理」跳能力页", () => {
    renderMenu();
    const options = within(screen.getByTestId("capability-menu-list")).getAllByRole("option");
    fireEvent.click(options[1]);
    expect(mocks.insert).toHaveBeenCalledWith(expect.any(HTMLElement), PLUGIN.ref);
    fireEvent.click(within(options[2]).getByRole("button"));
    expect(mocks.openCapabilityRef).toHaveBeenCalledWith(OFF_CLI.ref);
  });

  it("Chat 模式下的模式提示写出当前模式名", () => {
    mocks.catalog.localToolsAllowed = false;
    renderMenu({}, "chat");
    const list = screen.getByTestId("capability-menu-list");
    expect(
      within(list).getAllByText("composer.capMenu.modeNoticeNamed:mode.chat.label"),
    ).toHaveLength(2);
    expect(within(list).queryByText("composer.capMenu.modeNotice")).toBeNull();
  });

  it("插件行标接入方式：常驻 / 按需 / 工作区", () => {
    usePluginActivationStore.setState({ modes: { "demo.res": "resident" } });
    mocks.catalog.allItems = [
      conversationPlugin("demo.res"),
      conversationPlugin("demo.lazy"),
      WS_PLUGIN,
    ];
    renderMenu({ allSkills: [] });
    expect(tagOf("demo.res")).toBe("resident");
    expect(tagOf("demo.lazy")).toBe("onDemand");
    expect(tagOf("白板")).toBe("workspace");
    expect(pluginOption("白板")).toHaveTextContent("composer.capMenu.tag.workspace");
    act(() => usePluginActivationStore.setState({ modes: {} }));
  });

  it("工作区打开期间行尾是「正在打开…」；打开失败不插入，列表顶部出一行失败提示", async () => {
    let finish: (ok: boolean) => void = () => undefined;
    mocks.openWorkspace.mockReturnValue(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );
    const checkTriggers = vi.fn();
    mocks.catalog.allItems = [WS_PLUGIN];
    renderMenu({ allSkills: [], checkTriggers });
    fireEvent.click(pluginOption("白板"));
    expect(tagOf("白板")).toBe("opening");
    await act(async () => {
      finish(false);
    });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(checkTriggers).toHaveBeenCalled();
    const failed = screen.getByRole("alert");
    expect(failed.getAttribute("data-row-type")).toBe("openFailed");
    expect(failed).toHaveTextContent("composer.capMenu.openFailed:白板");
    expect(tagOf("白板")).toBe("workspace");
  });

  it("页脚「管理能力」进能力中心", () => {
    renderMenu();
    fireEvent.click(screen.getByText(/composer\.capMenu\.foot\.manage/));
    expect(mocks.openAbilityDomain).toHaveBeenCalledWith("all");
  });
});
