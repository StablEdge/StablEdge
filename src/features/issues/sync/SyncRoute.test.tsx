import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), emitUiEvent: vi.fn(async () => undefined) }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/emit")>()),
  emitUiEvent: mocks.emitUiEvent,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));

import type { IssueDetail } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { EVENT } from "../../../platform/events";
import { useChatStore } from "../../../stores/chatStore";
import { useConnectWizardStore } from "../../connect-hub/wizard/connectWizardStore";
import { IntakeDetail } from "../intake/IntakeDetail";
import { agentIntakeItem } from "../intake/intakeTestFixtures";
import { IssueCreateDialog } from "../IssueCreateDialog";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { ISSUE_SYNC_ROUTE_BUILTIN } from "./constants";
import { useIssueSyncStore } from "./issueSyncStore";
import { feishuInfo, githubInfo } from "./issueSyncTestFixtures";
import { SyncRouteDetailRow } from "./SyncRouteDetailRow";
import { routeValue } from "./syncRouteLogic";

const POLICY = {
  dispatchTiers: ["read_only", "local_edit", "commit"],
  defaultTier: "commit",
  defaultReviewer: "human",
  policyVersion: "v",
  titleMaxChars: 120,
  descriptionMaxChars: 8000,
  acceptanceMaxChars: 4000,
  priorityMax: 3,
};
const GITHUB_ROUTE = { platform: "github", target: "acme/app" };
const MIRROR = { ...GITHUB_ROUTE, externalId: "12", url: "https://github.com/acme/app/issues/12" };
const PLATFORMS = [githubInfo({ binding: { enabled: true } }), feishuInfo({ binding: null })];

function serve(routeState: unknown = { issueId: "iss-1", routes: [], mirrors: [] }) {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args?: { routes?: unknown }) => {
    if (cmd === CMD.ISSUE_SYNC_PLATFORMS) return PLATFORMS;
    if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
    if (cmd === CMD.ISSUE_CREATE) return issueRecord({ id: "iss-new" });
    if (cmd === CMD.ISSUE_SYNC_ROUTE_GET) return routeState;
    if (cmd === CMD.ISSUE_SYNC_ROUTE_SET)
      return { issueId: "iss-1", routes: args?.routes, mirrors: [MIRROR] };
    return [];
  });
}

function callOf(cmd: string) {
  return mocks.invokeCmd.mock.calls.find(([name]) => name === cmd);
}

function radio(testId: string): HTMLInputElement {
  return screen.getByTestId(testId).querySelector("input") as HTMLInputElement;
}

/** 详情右栏的「同步到」是一行下拉。 */
function detailSelect(): HTMLSelectElement {
  return screen.getByTestId("issue-sync-route-picker") as HTMLSelectElement;
}

describe("同步到（Q307）", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    mocks.emitUiEvent.mockClear();
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
    useIssuesStore.setState({ ...useIssuesStore.getInitialState(), loaded: true }, true);
    useChatStore.setState({ threads: [] } as never);
    useConnectWizardStore.setState({ request: null });
    serve();
  });

  it("新建弹窗默认内置；已启用平台显示目标，未连接的灰显并能打开连接向导", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    const picker = await screen.findByTestId("issue-create-sync-route");
    const builtin = screen.getByLabelText("内置（不外发）") as HTMLInputElement;
    expect(builtin.checked).toBe(true);
    await waitFor(() => expect(picker.textContent).toContain("GitHub · acme/app"));
    expect(radio("sync-route-option-github").disabled).toBe(false);
    expect(radio("sync-route-option-feishu_project").disabled).toBe(true);
    fireEvent.click(screen.getByTestId("sync-route-connect-feishu_project"));
    expect(useConnectWizardStore.getState().request).toMatchObject({
      platform: "feishu_project",
      capability: "issue_sync",
    });
    expect(mocks.emitUiEvent).not.toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, expect.anything());
  });

  it("新建时不选为内置（空路由），选了 GitHub 就随入参提交", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: "x" } });
    await waitFor(() => expect(radio("sync-route-option-github").disabled).toBe(false));
    fireEvent.click(radio("sync-route-option-github"));
    fireEvent.click(screen.getByRole("button", { name: "创建并派发" }));
    await waitFor(() => expect(callOf(CMD.ISSUE_CREATE)).toBeTruthy());
    const input = (callOf(CMD.ISSUE_CREATE)?.[1] as { input: { syncRoutes: unknown } }).input;
    expect(input.syncRoutes).toEqual([GITHUB_ROUTE]);
  });

  it("详情改掉已有远端的平台时先提示远端会保留，确认后才改", async () => {
    serve({ issueId: "iss-1", routes: [GITHUB_ROUTE], mirrors: [MIRROR] });
    const detail = { issue: issueRecord({ id: "iss-1" }), links: [], history: [], mandate: null };
    render(<SyncRouteDetailRow detail={detail as unknown as IssueDetail} />);
    await waitFor(() => expect(detailSelect().value).toBe(routeValue(GITHUB_ROUTE)));
    fireEvent.change(detailSelect(), { target: { value: ISSUE_SYNC_ROUTE_BUILTIN } });
    const kept = await screen.findByTestId("issue-sync-route-kept");
    expect(kept.textContent).toContain("远端 #12 会保留，不再更新");
    expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "确认修改" }));
    await waitFor(() => expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)).toBeTruthy());
    expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)?.[1]).toEqual({
      issueId: "iss-1",
      routes: [],
      scopeToken: "scope-token",
    });
  });

  it("详情收成一行下拉：默认内置，没连接的平台不能选并标「未连接」，能打开连接向导", async () => {
    const detail = { issue: issueRecord({ id: "iss-1" }), links: [], history: [], mandate: null };
    render(<SyncRouteDetailRow detail={detail as unknown as IssueDetail} />);
    await waitFor(() => expect(detailSelect().value).toBe(ISSUE_SYNC_ROUTE_BUILTIN));
    await waitFor(() => expect(detailSelect().options).toHaveLength(3));
    const [builtin, github, feishu] = Array.from(detailSelect().options);
    expect(builtin.textContent).toBe("内置（不外发）");
    expect(github.textContent).toBe("GitHub · acme/app");
    expect(github.disabled).toBe(false);
    expect(feishu.textContent).toBe("飞书项目（未连接）");
    expect(feishu.disabled).toBe(true);
    // 右栏里不再是一排单选。
    expect(screen.queryByRole("radio")).toBeNull();
    // 只有一个平台没连接：向导直接从这个平台开始。
    fireEvent.click(screen.getByTestId("sync-route-select-connect"));
    expect(useConnectWizardStore.getState().request).toMatchObject({
      platform: "feishu_project",
      capability: "issue_sync",
    });
    expect(mocks.emitUiEvent).not.toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, expect.anything());
  });

  it("详情：向导里启用了仓库，回来自动选中这一项；只连了账号或目标对不上的不动", async () => {
    const detail = { issue: issueRecord({ id: "iss-1" }), links: [], history: [], mandate: null };
    render(<SyncRouteDetailRow detail={detail as unknown as IssueDetail} />);
    await waitFor(() => expect(detailSelect().options).toHaveLength(3));
    fireEvent.click(screen.getByTestId("sync-route-select-connect"));
    const returnTo = useConnectWizardStore.getState().request?.returnTo;
    expect(returnTo).toBeTypeOf("function");

    act(() => returnTo?.({ platform: "github", target: null }));
    act(() => returnTo?.({ platform: "github", target: "acme/other" }));
    expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)).toBeUndefined();

    act(() => returnTo?.({ platform: "github", target: GITHUB_ROUTE.target }));
    await waitFor(() => expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)).toBeTruthy());
    expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)?.[1]).toEqual({
      issueId: "iss-1",
      routes: [GITHUB_ROUTE],
      scopeToken: "scope-token",
    });
  });

  it("详情已经关掉：向导回来不再改这条任务", async () => {
    const detail = { issue: issueRecord({ id: "iss-1" }), links: [], history: [], mandate: null };
    const view = render(<SyncRouteDetailRow detail={detail as unknown as IssueDetail} />);
    await waitFor(() => expect(detailSelect().options).toHaveLength(3));
    fireEvent.click(screen.getByTestId("sync-route-select-connect"));
    const returnTo = useConnectWizardStore.getState().request?.returnTo;
    view.unmount();
    act(() => returnTo?.({ platform: "github", target: GITHUB_ROUTE.target }));
    expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)).toBeUndefined();
  });

  it("详情选了别的平台又选回原来那项：撤掉待确认，不改", async () => {
    serve({ issueId: "iss-1", routes: [GITHUB_ROUTE], mirrors: [MIRROR] });
    const detail = { issue: issueRecord({ id: "iss-1" }), links: [], history: [], mandate: null };
    render(<SyncRouteDetailRow detail={detail as unknown as IssueDetail} />);
    await waitFor(() => expect(detailSelect().value).toBe(routeValue(GITHUB_ROUTE)));
    fireEvent.change(detailSelect(), { target: { value: ISSUE_SYNC_ROUTE_BUILTIN } });
    await screen.findByTestId("issue-sync-route-kept");
    fireEvent.change(detailSelect(), { target: { value: routeValue(GITHUB_ROUTE) } });
    await waitFor(() => expect(screen.queryByTestId("issue-sync-route-kept")).toBeNull());
    expect(callOf(CMD.ISSUE_SYNC_ROUTE_SET)).toBeUndefined();
  });

  it("待接入卡片显示 Agent 建议的「将同步到」，接入前可改", async () => {
    const item = agentIntakeItem({
      agent: { ...agentIntakeItem().agent!, syncRoutes: [GITHUB_ROUTE] } as never,
    });
    render(<IntakeDetail item={item} onAccepted={vi.fn()} />);
    const summary = await screen.findByTestId("sync-route-summary");
    await waitFor(() => expect(summary.textContent).toBe("将同步到：GitHub · acme/app"));
    fireEvent.click(screen.getByLabelText("内置（不外发）"));
    expect(summary.textContent).toBe("将同步到：内置（不外发）");
  });
});
