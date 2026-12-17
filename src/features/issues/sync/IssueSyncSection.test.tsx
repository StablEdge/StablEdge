import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  openExternal: vi.fn(async (_target: string) => undefined),
  emitUiEvent: vi.fn(async (_event: string, _payload: unknown) => undefined),
}));
vi.mock("../../../platform/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/shell")>()),
  openExternal: mocks.openExternal,
}));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));
vi.mock("../../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/emit")>()),
  emitUiEvent: mocks.emitUiEvent,
}));

import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import { EVENT } from "../../../platform/events";
import { useConnectWizardStore } from "../../connect-hub/wizard/connectWizardStore";
import { IssueSyncConflictList } from "./IssueSyncConflictList";
import { IssueSyncSection } from "./IssueSyncSection";
import { ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL } from "./constants";
import { conflictDetailText } from "./issueSyncLogic";
import { useIssueSyncStore } from "./issueSyncStore";
import { feishuInfo, githubInfo, GITHUB_NONE_VIEW } from "./issueSyncTestFixtures";

function serve(platforms: IssueSyncPlatformInfo[], verify?: unknown) {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.ISSUE_SYNC_PLATFORMS) return platforms;
    if (cmd === CMD.ISSUE_SYNC_VERIFY) return verify;
    if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
    return null;
  });
}

describe("IssueSyncSection", () => {
  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
    useConnectWizardStore.setState({ request: null });
  });

  it("hides Feishu Project when the edition does not offer it", async () => {
    serve([githubInfo(), feishuInfo({ available: false })]);
    render(<IssueSyncSection />);
    expect(await screen.findByTestId("issue-sync-card-github")).toBeTruthy();
    expect(screen.queryByTestId("issue-sync-card-feishu_project")).toBeNull();
  });

  it("shows Feishu credential fields in team edition and clears them after saving", async () => {
    serve([githubInfo(), feishuInfo({ storedFields: [], binding: null })]);
    render(<IssueSyncSection />);
    const secret = (await screen.findByTestId(
      "issue-sync-field-feishu_project-plugin_secret",
    )) as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(
      (screen.getByTestId("issue-sync-field-feishu_project-plugin_id") as HTMLInputElement).type,
    ).toBe("text");
    fireEvent.change(secret, { target: { value: "s3cret" } });
    fireEvent.click(screen.getByTestId("issue-sync-credentials-save-feishu_project"));
    await waitFor(() =>
      expect(
        mocks.invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_SYNC_CREDENTIALS_SAVE),
      ).toBe(true),
    );
    await waitFor(() => expect(secret.value).toBe(""));
    expect(screen.queryByTestId("issue-sync-binding-feishu_project")).toBeNull();
  });

  it("A1/A2：已有代码托管账号时显示已连接、能直接绑定，不再给第二个令牌框", async () => {
    serve([
      githubInfo({
        binding: null,
        githubCredential: { kind: "forge", login: "octo", forgeTokenMissing: false },
      }),
    ]);
    render(<IssueSyncSection />);
    const area = await screen.findByTestId("issue-sync-github-credential");
    expect(area.getAttribute("data-state")).toBe("forge");
    // 没开同步时没有东西可断开（账号在「代码托管账号」里管）。
    expect(screen.queryByTestId("issue-sync-disconnect-github")).toBeNull();
    expect(screen.getByTestId("issue-sync-github-identity").textContent).toMatch(
      /octo|credentials\.github\.forge/,
    );
    expect(screen.getByTestId("issue-sync-binding-github")).toBeTruthy();
    expect(screen.queryByTestId("issue-sync-legacy-toggle")).toBeNull();
    expect(screen.queryByTestId("issue-sync-field-github-token")).toBeNull();
    fireEvent.click(screen.getByTestId("issue-sync-open-forge"));
    expect(mocks.emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: "connect.forge",
    });
  });

  it("A2：没有代码托管账号时只指向连接向导，不再给令牌输入框（Q-159）", async () => {
    serve([githubInfo({ binding: null, githubCredential: GITHUB_NONE_VIEW })]);
    render(<IssueSyncSection />);
    const area = await screen.findByTestId("issue-sync-github-credential");
    expect(area.getAttribute("data-state")).toBe("missing");
    // 还没用上代码托管账号：「去连接」打开连接向导（登录 → 选仓库），不跳去别的设置页。
    mocks.emitUiEvent.mockClear();
    fireEvent.click(screen.getByTestId("issue-sync-open-forge"));
    expect(useConnectWizardStore.getState().request).toEqual({
      platform: "github",
      capability: "issue_sync",
    });
    expect(mocks.emitUiEvent).not.toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, expect.anything());
    expect(screen.queryByTestId("issue-sync-binding-github")).toBeNull();
    // 没有第二条路：没有折叠的令牌框，也不会去保存任务同步令牌。
    expect(screen.queryByTestId("issue-sync-legacy-toggle")).toBeNull();
    expect(screen.queryByTestId("issue-sync-field-github-token")).toBeNull();
    expect(screen.queryByTestId("issue-sync-credentials-save-github")).toBeNull();
    expect(
      mocks.invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_SYNC_CREDENTIALS_SAVE),
    ).toBe(false);
    expect(screen.getByTestId("issue-sync-github-hint").textContent).toMatch(
      /hint\.missing|代码托管账号/,
    );
  });

  it("Q-159：只存着旧令牌、同步还开着：显示未连接，不给绑定表单，但能停掉同步；飞书项目不受影响", async () => {
    serve([
      githubInfo({ binding: { enabled: true }, githubCredential: GITHUB_NONE_VIEW }),
      feishuInfo({ storedFields: [], binding: null }),
    ]);
    render(<IssueSyncSection />);
    const area = await screen.findByTestId("issue-sync-github-credential");
    expect(area.getAttribute("data-state")).toBe("missing");
    expect(screen.queryByTestId("issue-sync-binding-github")).toBeNull();
    expect(screen.getAllByTestId("issue-sync-github-credential")).toHaveLength(1);
    expect(screen.getByTestId("issue-sync-credentials-feishu_project")).toBeTruthy();
    // 确认框说的是「停止同步」，不再说删除令牌（断开不动任何凭据）。
    fireEvent.click(screen.getByTestId("issue-sync-disconnect-github"));
    expect(
      await screen.findByText(/disconnect\.messageGithub|停止 GitHub 的任务同步/),
    ).toBeTruthy();
  });

  it("A2：代码托管账号令牌缺失时给警示，按没有可用账号处理", async () => {
    serve([
      githubInfo({
        binding: { enabled: true },
        githubCredential: { kind: "none", login: null, forgeTokenMissing: true },
      }),
    ]);
    render(<IssueSyncSection />);
    const area = await screen.findByTestId("issue-sync-github-credential");
    expect(area.getAttribute("data-state")).toBe("missing");
    expect(screen.getByTestId("issue-sync-github-hint").textContent).toMatch(
      /hint\.forgeTokenMissing|令牌缺失/,
    );
  });

  it("verifies and shows only the missing permissions", async () => {
    serve([githubInfo()], {
      ok: false,
      missingPermissions: ["issues:write"],
      errorCode: "ISSUE_SYNC_PERMISSION_MISSING",
    });
    render(<IssueSyncSection />);
    fireEvent.click(await screen.findByTestId("issue-sync-verify-github"));
    const failed = await screen.findByTestId("issue-sync-verify-failed");
    expect(failed.textContent).toContain("issues:write");
    const call = mocks.invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_SYNC_VERIFY);
    expect(call?.[1]).toMatchObject({ platform: "github", target: "acme/app" });
  });

  it("offers retry when outbound items failed", async () => {
    serve([githubInfo({ failedOutbox: 2, binding: { enabled: true } })]);
    render(<IssueSyncSection />);
    fireEvent.click(await screen.findByTestId("issue-sync-retry-github"));
    await waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_SYNC_RETRY, {
        platform: "github",
        scopeToken: "scope-token",
      }),
    );
  });
});

function serveConflict(detail: string, link = "") {
  mocks.invokeCmd.mockReset();
  mocks.invokeCmd.mockImplementation(async (cmd: string) =>
    cmd === CMD.ISSUE_SYNC_CONFLICTS
      ? [
          {
            id: "c1",
            issueId: "iss-1",
            platform: "github",
            externalId: "7",
            link,
            detail,
            at: 1,
          },
        ]
      : null,
  );
}

describe("IssueSyncConflictList", () => {
  beforeEach(() => {
    mocks.openExternal.mockClear();
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
  });

  const REMOTE_BUTTON = /打开外部页面|openRemote/;

  it("opens a web link with the system browser", async () => {
    serveConflict("外部改了状态", "https://github.com/acme/app/issues/7");
    render(<IssueSyncConflictList onOpenIssue={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: REMOTE_BUTTON }));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://github.com/acme/app/issues/7");
  });

  it("keeps stabledge://todo in the app: no remote button, the local task still opens", async () => {
    serveConflict("外部改了状态", "stabledge://todo/0b6f4c1e-6c1a-4c55-9f4e-2d7a1f3c9e10");
    const onOpen = vi.fn();
    render(<IssueSyncConflictList onOpenIssue={onOpen} />);
    fireEvent.click(await screen.findByRole("button", { name: /查看任务|openIssue/ }));
    expect(onOpen).toHaveBeenCalledWith("iss-1");
    expect(screen.queryByRole("button", { name: REMOTE_BUTTON })).toBeNull();
    expect(mocks.openExternal).not.toHaveBeenCalled();
  });

  it.each(["file:///C:/Windows/System32/cmd.exe", "javascript:alert(1)"])(
    "never hands %s to the system",
    async (link) => {
      serveConflict("外部改了状态", link);
      render(<IssueSyncConflictList onOpenIssue={vi.fn()} />);
      expect(await screen.findByText("外部改了状态")).toBeTruthy();
      expect(screen.queryByRole("button", { name: REMOTE_BUTTON })).toBeNull();
      expect(mocks.openExternal).not.toHaveBeenCalled();
    },
  );

  it("lists conflicts and opens the local task", async () => {
    serveConflict("外部改了状态");
    const onOpen = vi.fn();
    render(<IssueSyncConflictList onOpenIssue={onOpen} />);
    expect(await screen.findByText("外部改了状态")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /查看任务|openIssue/ }));
    expect(onOpen).toHaveBeenCalledWith("iss-1");
  });

  it("shows the localized note instead of the raw marker for a withdrawn task", async () => {
    serveConflict(ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL);
    render(<IssueSyncConflictList onOpenIssue={vi.fn()} />);
    const list = await screen.findByTestId("issue-sync-conflicts");
    await waitFor(() =>
      expect(list.textContent).toMatch(/conflict\.revokedScrubbed|任务已撤回，说明已清理/),
    );
    expect(list.textContent).not.toContain(ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL);
  });

  it("maps only the exact marker; other notes pass through", () => {
    const echo = (key: string) => `t:${key}`;
    expect(conflictDetailText(ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL, echo)).toBe(
      "t:issues.sync.conflict.revokedScrubbed",
    );
    expect(conflictDetailText("外部改了状态", echo)).toBe("外部改了状态");
    expect(conflictDetailText(`${ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL}x`, echo)).toBe(
      `${ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL}x`,
    );
    expect(conflictDetailText("", echo)).toBe("");
  });
});
