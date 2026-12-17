import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_SHRINK_CLASS,
  CATALOG_SINGLE_TRACK_CLASS,
  CATALOG_TRUNCATE_CLASS,
} from "../../../components/Skills/catalogCardStyles";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { LONG_UNBROKEN_PATH, cliTool, npxTool } from "./__fixtures__/cliFixtures";
import { callsOf, fire, route } from "./__fixtures__/cliTestHarness";
import { CliLoadedSection } from "./CliLoadedSection";
import { CLI_CARD_WRAPPER_CLASS } from "./constants";

const invoke = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());

// codegen 之前生成常量里还没有 CLI 事件：按契约值补上；生成后同名同值，显式键放在展开之后避免 TS2783。
vi.mock("../../../generated/ipc_constants", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../generated/ipc_constants")>();
  return {
    ...original,
    HOST_EVENT: { ...original.HOST_EVENT, CLI_CATALOG_CHANGED: "cli_catalog_changed" },
  };
});
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return Promise.resolve(() => undefined);
  }),
}));
vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

const cardNames = () =>
  screen.getAllByTestId("cli-tool-card").map((card) => card.getAttribute("data-tool-name"));

const cardOf = (name: string) =>
  screen
    .getAllByTestId("cli-tool-card")
    .find((card) => card.getAttribute("data-tool-name") === name) as HTMLElement;

describe("CliLoadedSection（方案 B：列出全部已登记 CLI，完整卡片）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    listeners.clear();
  });

  it("有登记的 CLI 时显示区块：标题、名称、版本、密钥变量名，以及开关和 ⋯", async () => {
    route(invoke, { [CMD.CLI_LIST]: () => [cliTool()] });
    render(<CliLoadedSection />);
    const section = await screen.findByTestId("cli-loaded-section");
    expect(section.firstElementChild?.textContent).toContain("CLI");
    expect(cardNames()).toEqual(["gh"]);
    expect(screen.getByText("版本：gh version 2.60.0")).toBeTruthy();
    expect(screen.getByTestId("cli-card-env").textContent).toBe("密钥变量：GH_TOKEN");
    expect(within(section).getByRole("switch", { name: "启用或停用 gh" })).toBeTruthy();
    expect(within(section).getByRole("button", { name: "gh 的更多操作" })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(CMD.CLI_LIST);
    expect(callsOf(invoke, CMD.CLI_LIST_AVAILABLE)).toHaveLength(0);
  });

  it("一个都没登记时整块不渲染；读失败也不渲染区块", async () => {
    route(invoke, { [CMD.CLI_LIST]: () => [] });
    const { container, unmount } = render(<CliLoadedSection />);
    await waitFor(() => expect(callsOf(invoke, CMD.CLI_LIST)).toHaveLength(1));
    expect(container.innerHTML).toBe("");
    unmount();

    route(invoke, {
      [CMD.CLI_LIST]: () => {
        throw new Error("boom");
      },
    });
    const second = render(<CliLoadedSection />);
    await waitFor(() => expect(callsOf(invoke, CMD.CLI_LIST)).toHaveLength(2));
    expect(second.container.innerHTML).toBe("");
  });

  it("停用的、未找到的也列出：停用的开关为关，未找到的显示状态角标并禁用开关", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [
        cliTool(),
        cliTool({ name: "git", enabled: false }),
        cliTool({ name: "ffmpeg", enabled: false, status: "not_found", path: null }),
      ],
    });
    render(<CliLoadedSection />);
    await screen.findByTestId("cli-loaded-section");
    expect(cardNames()).toEqual(["gh", "git", "ffmpeg"]);
    const gitSwitch = within(cardOf("git")).getByRole("switch");
    expect(gitSwitch).toHaveAttribute("aria-checked", "false");
    expect(gitSwitch).not.toBeDisabled();
    const ffmpeg = cardOf("ffmpeg");
    expect(within(ffmpeg).getByText("未找到")).toBeTruthy();
    expect(within(ffmpeg).getByRole("switch")).toBeDisabled();
  });

  it("点卡片原地打开编辑弹窗；开关带作用域令牌调用 cli_set_enabled，卡片留在原处", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool()],
      [CMD.CLI_SET_ENABLED]: () => [cliTool({ enabled: false })],
    });
    render(<CliLoadedSection />);
    const section = await screen.findByTestId("cli-loaded-section");
    fireEvent.click(within(section).getByRole("switch"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_SET_ENABLED, {
        name: "gh",
        enabled: false,
        scopeToken: "scope-1",
      }),
    );
    await waitFor(() =>
      expect(within(section).getByRole("switch")).toHaveAttribute("aria-checked", "false"),
    );
    expect(cardNames()).toEqual(["gh"]);
    expect(screen.queryByText("编辑 CLI「gh」")).toBeNull();

    fireEvent.click(within(section).getByRole("button", { name: "gh" }));
    expect(await screen.findByText("编辑 CLI「gh」")).toBeTruthy();
  });

  it("⋯ 里删除先弹确认，确认后调 cli_remove，删空后区块消失", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool()],
      [CMD.CLI_REMOVE]: () => [],
    });
    render(<CliLoadedSection />);
    fireEvent.click(await screen.findByRole("button", { name: "gh 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const title = await screen.findByText("删除 CLI「gh」");
    const dialog = title.closest("[role='dialog']") ?? document.body;
    fireEvent.click(within(dialog as HTMLElement).getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_REMOVE, { name: "gh", scopeToken: "scope-1" }),
    );
    await waitFor(() => expect(screen.queryByTestId("cli-loaded-section")).toBeNull());
  });

  it("npx 条目和 CLI 页签一样展示登记信息，不再显示宿主 invocation 行", async () => {
    route(invoke, { [CMD.CLI_LIST]: () => [cliTool(), npxTool()] });
    render(<CliLoadedSection />);
    await screen.findByTestId("cli-loaded-section");
    expect(within(cardOf("mcp-inspector")).getByTestId("cli-card-npx-spec").textContent).toBe(
      "npx 包：@modelcontextprotocol/inspector@0.14.0",
    );
    expect(screen.queryByTestId("cli-card-invocation")).toBeNull();
  });

  it("布局：超长无断点路径不撑出网格列，单行省略、悬停看全文，只留在自己的卡里", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [
        cliTool({ name: "jq", path: LONG_UNBROKEN_PATH }),
        cliTool({ name: "lark-cli" }),
      ],
    });
    render(<CliLoadedSection />);
    await screen.findByTestId("cli-loaded-section");
    const [jq, lark] = screen.getAllByTestId("cli-tool-card");
    for (const wrapper of [jq, lark]) {
      expect(wrapper.className).toBe(CLI_CARD_WRAPPER_CLASS);
      expect(wrapper).toHaveClass(CATALOG_SHRINK_CLASS, CATALOG_SINGLE_TRACK_CLASS);
      expect(wrapper.firstElementChild).toHaveClass(CATALOG_SHRINK_CLASS);
    }

    const card = jq.firstElementChild as HTMLElement;
    expect(within(card).getByTestId("cli-card-details")).toHaveClass(CATALOG_SHRINK_CLASS);
    const path = within(card).getByTestId("cli-card-path");
    expect(path).toHaveClass(CATALOG_TRUNCATE_CLASS);
    expect(path).toHaveAttribute("title", LONG_UNBROKEN_PATH);
    expect(lark).not.toContainElement(path);
  });

  it("cli_catalog_changed 后重读并跟着更新；变空后区块消失", async () => {
    const responses = [[cliTool()], [cliTool(), cliTool({ name: "git", enabled: false })], []];
    let call = 0;
    route(invoke, {
      [CMD.CLI_LIST]: () => responses[Math.min(call++, responses.length - 1)],
    });
    render(<CliLoadedSection />);
    await screen.findByTestId("cli-loaded-section");
    expect(cardNames()).toEqual(["gh"]);

    fire(listeners, EVENT.HOST.CLI_CATALOG_CHANGED);
    await waitFor(() => expect(cardNames()).toEqual(["gh", "git"]));

    fire(listeners, EVENT.HOST.CLI_CATALOG_CHANGED);
    await waitFor(() => expect(screen.queryByTestId("cli-loaded-section")).toBeNull());
    expect(callsOf(invoke, CMD.CLI_LIST)).toHaveLength(3);
  });
});
