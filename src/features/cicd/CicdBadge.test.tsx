import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CicdProject, CicdRun } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { useEditorStore } from "../../stores/editorStore";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  emitUiEvent: vi.fn(async () => {}),
}));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../platform/emit", () => ({ emitUiEvent: mocks.emitUiEvent }));

import { useConnectWizardStore } from "../connect-hub/wizard/connectWizardStore";
import { CicdBadge } from "./CicdBadge";
import { useCicdStore } from "./cicdStore";

const ROOT = "D:\\proj";
const SNAPSHOT = {
  memberRoot: ROOT,
  changedByPath: {},
  repoRoot: ROOT,
  isRepo: true,
  branch: "main",
  userName: null,
  hasRemote: true,
  tracking: { upstream: "origin/main", ahead: 0, behind: 0 },
  headShort: "c1",
  headCommit: "c1",
  changes: [],
  operation: "none",
  externalOp: null,
  conflicts: [],
  remotes: [],
  unavailableReason: null,
  version: 1,
} as unknown as MemberGitSnapshot;

function project(patch: Partial<CicdProject>): CicdProject {
  return {
    status: "ready",
    repoRoot: ROOT,
    remote: "origin",
    remotes: ["origin"],
    platform: "github",
    host: "github.com",
    repoPath: "me/proj",
    accountKey: "github|github.com|me",
    candidates: [],
    canWrite: true,
    hasConfig: true,
    ...patch,
  };
}

const RUN: CicdRun = {
  id: "42",
  number: 7,
  name: "Build",
  configPath: null,
  branch: "main",
  commit: "c1",
  event: "push",
  state: "failed",
  webUrl: null,
  createdAt: null,
  updatedAt: null,
  attempt: 1,
};

function route(current: CicdProject): void {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case CMD.CICD_PROJECT:
        return current;
      case CMD.CICD_WORKFLOWS:
        return [];
      case CMD.CICD_COMMIT_RUNS:
        return { commit: "c1", runs: [RUN], overall: "failed" };
      case CMD.CICD_RECENT_RUNS:
        return [RUN];
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.emitUiEvent.mockClear();
  useCicdStore.setState(useCicdStore.getInitialState(), true);
  useEditorStore.setState({ tabs: [], activeKey: null });
  useConnectWizardStore.setState({ request: null });
});

describe("状态栏徽标：没连账号", () => {
  it("显示灰色徽标，弹层里引导连接账号并收起", async () => {
    route(project({ status: "account_required", accountKey: null }));
    render(<CicdBadge root={ROOT} snapshot={SNAPSHOT} />);
    const badge = await screen.findByTestId("cicd-badge");
    expect(badge.className).toContain("text-fg-subtle");
    expect(badge.getAttribute("title")).toContain("还没有连接代码托管账号");
    expect(mocks.invokeCmd).not.toHaveBeenCalledWith(CMD.CICD_COMMIT_RUNS, expect.anything());

    fireEvent.click(badge);
    fireEvent.click(await screen.findByTestId("cicd-connect-account"));
    // 打开连接向导，平台和服务器地址按项目带上；不再跳去设置页。
    const request = useConnectWizardStore.getState().request;
    expect(request).toMatchObject({ platform: "github", capability: "ci", hostHint: "github.com" });
    expect(mocks.emitUiEvent).not.toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, expect.anything());
    await waitFor(() => expect(screen.queryByTestId("cicd-popover")).toBeNull());

    // 连上后重读项目状态。
    const before = mocks.invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.CICD_PROJECT).length;
    request?.returnTo?.({ platform: "github", target: null });
    await waitFor(() =>
      expect(mocks.invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.CICD_PROJECT).length).toBe(
        before + 1,
      ),
    );
  });

  it("没有远端 / 平台不支持时仍然不显示", async () => {
    route(project({ status: "no_remote" }));
    const { container } = render(<CicdBadge root={ROOT} snapshot={SNAPSHOT} />);
    await waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_PROJECT, expect.anything()),
    );
    expect(container.querySelector("[data-testid='cicd-badge']")).toBeNull();
  });
});
