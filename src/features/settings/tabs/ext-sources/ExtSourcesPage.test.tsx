import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliCatalogView, ExtSourceStatus } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { cliTool } from "../../../abilities/cli/__fixtures__/cliFixtures";
import { callsOf, route } from "../../../abilities/cli/__fixtures__/cliTestHarness";
import { EXT_TEST_ID } from "./extSourcesModel";
import { ExtSourcesPage } from "./ExtSourcesPage";

const invoke = vi.hoisted(() => vi.fn());
const edition = vi.hoisted(() => ({ teamOnlyHidden: false }));

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: invoke,
  invokeCommand: invoke,
}));
vi.mock("../../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../edition", () => ({ isTeamOnlyHidden: () => edition.teamOnlyHidden }));

const CATALOG_ID = "tool-a";
const SOURCE_ID = "source_a";

const view: CliCatalogView = {
  id: CATALOG_ID,
  kind: "cli",
  displayNameKey: "cli.catalog.tool-a.name",
  identityBearing: true,
  login: "terminal",
  hasSetup: false,
  source: "npm",
  package: "tool-a",
  version: "1.0.0",
  bin: "tool-a",
  supported: ">=1.0.0",
  presetSummaryKey: null,
  url: null,
  registeredName: CATALOG_ID,
  pendingVerification: [],
};

function sourceRow(overrides: Partial<ExtSourceStatus> = {}): ExtSourceStatus {
  return {
    source: SOURCE_ID,
    catalogId: CATALOG_ID,
    kind: "issue",
    enabled: false,
    lastPullAt: null,
    nextPullAt: null,
    pullFailures: 0,
    lastErrorCode: null,
    lastCount: null,
    pausedAuth: false,
    ...overrides,
  };
}

function routeHost() {
  route(invoke, {
    [CMD.CLI_CATALOG_LIST]: () => [view],
    [CMD.CLI_LIST]: () => [cliTool({ name: CATALOG_ID, catalogId: CATALOG_ID })],
    [CMD.ISSUE_EXT_SOURCES_STATUS]: () => [sourceRow()],
    [CMD.CLI_CATALOG_STATUS]: () => ({
      catalogId: CATALOG_ID,
      state: "logged_in",
      accountLabel: null,
      checkedAt: 1,
    }),
    [CMD.ISSUE_EXT_SOURCE_SET_ENABLED]: (args) => sourceRow({ enabled: Boolean(args.enabled) }),
  });
}

describe("ExtSourcesPage（S01）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invoke.mockReset();
    edition.teamOnlyHidden = false;
  });

  it("来源开关调 issue_ext_source_set_enabled，带账号作用域令牌", async () => {
    routeHost();
    render(<ExtSourcesPage />);
    const row = await screen.findByTestId(EXT_TEST_ID.source);
    const toggle = within(row).getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(callsOf(invoke, CMD.ISSUE_EXT_SOURCE_SET_ENABLED)).toHaveLength(1));
    expect(callsOf(invoke, CMD.ISSUE_EXT_SOURCE_SET_ENABLED)[0][1]).toEqual({
      source: SOURCE_ID,
      enabled: true,
      scopeToken: "scope-1",
    });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });

  it("团队版只在页头显示一处跳到「派任务进来」的链接；个人版（teamOnly 隐藏）不渲染", async () => {
    routeHost();
    const { unmount } = render(<ExtSourcesPage />);
    expect(await screen.findByTestId(EXT_TEST_ID.boundaryLink)).toBeTruthy();
    expect(screen.getAllByText("去设置")).toHaveLength(1);
    unmount();

    edition.teamOnlyHidden = true;
    render(<ExtSourcesPage />);
    await screen.findByTestId(EXT_TEST_ID.source);
    expect(screen.queryByTestId(EXT_TEST_ID.boundaryLink)).toBeNull();
    expect(screen.queryByText("去设置")).toBeNull();
  });
});
