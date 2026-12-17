import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { CommandError } from "../../../platform/invoke";
import { cliTool } from "./__fixtures__/cliFixtures";
import { callsOf, fire, route } from "./__fixtures__/cliTestHarness";
import { CliSection } from "./CliSection";
import { LOCAL_CLI_DETECT_FAILED, LOCAL_CLI_NOT_FOUND } from "./constantsErrors";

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

const hostError = (code: string) => new CommandError({ code, message: "raw", retryable: false });

describe("CliSection", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    listeners.clear();
  });

  it("成功：列出条目卡片，读命令不带作用域令牌", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool(), cliTool({ name: "ffmpeg", status: "not_found" })],
    });
    render(<CliSection />);
    const cards = await screen.findAllByTestId("cli-tool-card");
    expect(cards.map((card) => card.getAttribute("data-tool-name"))).toEqual(["gh", "ffmpeg"]);
    expect(within(cards[1]).getByText("未找到")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(CMD.CLI_LIST);
  });

  it("边界：空列表显示先扫描的提示", async () => {
    route(invoke, { [CMD.CLI_LIST]: () => [] });
    render(<CliSection />);
    expect(await screen.findByText("还没有登记 CLI")).toBeTruthy();
    expect(screen.getByText(/先点「扫描本机」/)).toBeTruthy();
  });

  it("事件：cli_catalog_changed 触发后重读列表", async () => {
    let calls = 0;
    route(invoke, {
      [CMD.CLI_LIST]: () => {
        calls += 1;
        return calls === 1 ? [cliTool()] : [cliTool(), cliTool({ name: "git" })];
      },
    });
    render(<CliSection />);
    await screen.findByTestId("cli-tool-card");
    expect(EVENT.HOST.CLI_CATALOG_CHANGED).toBe("cli_catalog_changed");
    fire(listeners, EVENT.HOST.CLI_CATALOG_CHANGED);
    await waitFor(() => expect(screen.getAllByTestId("cli-tool-card")).toHaveLength(2));
    expect(callsOf(invoke, CMD.CLI_LIST)).toHaveLength(2);
  });

  it("成功：扫描带作用域令牌，换上宿主返回的全量列表", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [],
      [CMD.CLI_SCAN]: () => [cliTool(), cliTool({ name: "git" })],
    });
    render(<CliSection />);
    fireEvent.click(await screen.findByRole("button", { name: "扫描本机" }));
    await waitFor(() => expect(screen.getAllByTestId("cli-tool-card")).toHaveLength(2));
    expect(invoke).toHaveBeenCalledWith(CMD.CLI_SCAN, { scopeToken: "scope-1" });
  });

  it("失败：扫描检测失败时按错误码显示文案，不回显宿主原文", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [],
      [CMD.CLI_SCAN]: () => {
        throw hostError(LOCAL_CLI_DETECT_FAILED);
      },
    });
    render(<CliSection />);
    fireEvent.click(await screen.findByRole("button", { name: "扫描本机" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "检测失败：无法运行该程序或检测超时。",
    );
  });

  it("失败：读列表的未知错误码回落到宿主 message", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => {
        throw hostError("SOMETHING_ELSE");
      },
    });
    render(<CliSection />);
    expect((await screen.findByRole("alert")).textContent).toBe("raw");
  });

  it("成功：开关带作用域令牌调用 cli_set_enabled", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool({ enabled: false })],
      [CMD.CLI_SET_ENABLED]: () => [cliTool()],
    });
    render(<CliSection />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_SET_ENABLED, {
        name: "gh",
        enabled: true,
        scopeToken: "scope-1",
      }),
    );
    await waitFor(() => expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true"));
  });

  it("交互：点卡片原地打开这一项的编辑弹窗", async () => {
    route(invoke, { [CMD.CLI_LIST]: () => [cliTool()] });
    render(<CliSection />);
    fireEvent.click(await screen.findByRole("button", { name: "gh" }));
    expect(await screen.findByText("编辑 CLI「gh」")).toBeTruthy();
  });

  it("成功：重新检测带名字与作用域令牌", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool()],
      [CMD.CLI_REDETECT]: () => [cliTool()],
    });
    render(<CliSection />);
    fireEvent.click(await screen.findByRole("button", { name: "gh 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "重新检测" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_REDETECT, { name: "gh", scopeToken: "scope-1" }),
    );
  });

  it("删除：先弹确认，取消不删；确认后才调 cli_remove", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool()],
      [CMD.CLI_REMOVE]: () => [],
    });
    render(<CliSection />);
    const openDelete = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "gh 的更多操作" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
      return screen.findByText("删除 CLI「gh」");
    };
    await openDelete();
    expect(callsOf(invoke, CMD.CLI_REMOVE)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByText("删除 CLI「gh」")).toBeNull());
    expect(callsOf(invoke, CMD.CLI_REMOVE)).toHaveLength(0);

    const title = await openDelete();
    const dialog = title.closest("[role='dialog']") ?? document.body;
    fireEvent.click(within(dialog as HTMLElement).getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(CMD.CLI_REMOVE, { name: "gh", scopeToken: "scope-1" }),
    );
    expect(await screen.findByText("还没有登记 CLI")).toBeTruthy();
  });

  it("失败：删除时条目已不存在，显示对应文案", async () => {
    route(invoke, {
      [CMD.CLI_LIST]: () => [cliTool()],
      [CMD.CLI_REMOVE]: () => {
        throw hostError(LOCAL_CLI_NOT_FOUND);
      },
    });
    render(<CliSection />);
    fireEvent.click(await screen.findByRole("button", { name: "gh 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const title = await screen.findByText("删除 CLI「gh」");
    const dialog = title.closest("[role='dialog']") ?? document.body;
    fireEvent.click(within(dialog as HTMLElement).getByRole("button", { name: "删除" }));
    expect(await screen.findByText("该 CLI 条目不存在，可能已被删除。")).toBeTruthy();
  });
});
