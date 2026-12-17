import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplyOutcome, BranchView } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { useEditChangesStore } from "../../stores/editChangesStore";
import { IntegrationBranchBar } from "./IntegrationBranchBar";
import { useSubagentBranchStore } from "./subagentBranchStore";

const state = vi.hoisted(() => ({
  branches: [] as BranchView[],
  outcomes: [] as ApplyOutcome[],
}));
const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "subagent_branch_list") return { branches: state.branches };
    if (cmd === "subagent_integration_apply") return state.outcomes.shift();
    if (cmd === "edit_changes_list" || cmd === "edit_batches_list") return [];
    return null;
  }),
);
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
const pickDirectoryPath = vi.hoisted(() => vi.fn(async () => "D:/repo-moved"));
vi.mock("../../platform/dialog", () => ({ pickDirectoryPath }));
const scheduleFileMutationRefresh = vi.hoisted(() => vi.fn());
vi.mock("../../stores/streamHandlers/fileRefresh", () => ({ scheduleFileMutationRefresh }));

function integration(overrides: Partial<BranchView> = {}): BranchView {
  return {
    name: "integration",
    branch: "stabledge/abc/integration",
    kind: "integration",
    repo_key: "repo-key",
    state: "open",
    slot_state: null,
    base_commit: "0123456789ab",
    base_branch: "main",
    base_root: "D:/repo",
    commits: 2,
    diff_stat: " 2 files changed, 5 insertions(+)",
    pending_merge: null,
    shadow: false,
    ...overrides,
  };
}

function applyArgs(override: boolean, targetRoot: string | null, repoKey = "repo-key") {
  return {
    threadId: "t1",
    targetBranchOverride: override,
    targetRoot,
    repoKey,
    scopeToken: "scope",
  };
}

beforeEach(() => {
  invokeCmd.mockClear();
  pickDirectoryPath.mockClear();
  scheduleFileMutationRefresh.mockClear();
  state.branches = [integration()];
  state.outcomes = [];
  useSubagentBranchStore.setState({ branchesByThread: {} });
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
  useChatStore.setState({ streamingByThread: {} } as never);
});

describe("IntegrationBranchBar", () => {
  it("stays hidden without an unapplied integration branch", async () => {
    state.branches = [integration({ state: "applied" })];
    const { container } = render(<IntegrationBranchBar threadId="t1" active />);
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("subagent_branch_list", { threadId: "t1" }),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("applies to the workspace without committing and refreshes changed files", async () => {
    const user = userEvent.setup();
    state.outcomes = [
      {
        status: "applied",
        integration: "stabledge/abc/integration",
        target_root: "D:/repo",
        files: ["src/a.ts"],
        batch_id: "apply-1",
        committed: false,
        commit: null,
        commit_error: null,
        shadow: false,
      },
    ];
    render(<IntegrationBranchBar threadId="t1" active />);
    await user.click(await screen.findByTestId("integration-apply"));
    expect(invokeCmd).toHaveBeenCalledWith("subagent_integration_apply", applyArgs(false, null));
    expect(scheduleFileMutationRefresh).toHaveBeenCalledWith("D:/repo/src/a.ts");
    expect(invokeCmd).toHaveBeenCalledWith("edit_batches_list", { threadId: "t1" });
  });

  it("offers applying to the current branch after base_branch_changed", async () => {
    const user = userEvent.setup();
    state.outcomes = [
      { status: "base_branch_changed", base_branch: "main", current_branch: "feature" },
      { status: "workspace_conflict", files: ["src/a.ts"] },
    ];
    render(<IntegrationBranchBar threadId="t1" active />);
    await user.click(await screen.findByTestId("integration-apply"));
    expect(await screen.findByText("integration.baseBranchChanged")).toBeInTheDocument();

    await user.click(screen.getByTestId("integration-apply-override"));
    expect(invokeCmd).toHaveBeenCalledWith("subagent_integration_apply", applyArgs(true, null));
    expect(await screen.findByText("integration.workspaceConflict")).toBeInTheDocument();
    expect(screen.queryByTestId("integration-apply-override")).toBeNull();
  });

  it("lets the user pick another folder after base_root_missing", async () => {
    const user = userEvent.setup();
    state.outcomes = [
      { status: "base_root_missing", base_root: "D:/repo" },
      { status: "conflict", integration: "stabledge/abc/integration", conflict_files: ["x"] },
    ];
    render(<IntegrationBranchBar threadId="t1" active />);
    await user.click(await screen.findByTestId("integration-apply"));
    await user.click(await screen.findByTestId("integration-pick-root"));
    expect(pickDirectoryPath).toHaveBeenCalled();
    expect(invokeCmd).toHaveBeenCalledWith(
      "subagent_integration_apply",
      applyArgs(false, "D:/repo-moved"),
    );
    expect(await screen.findByText("integration.conflict")).toBeInTheDocument();
  });

  it("shows one row per repo and applies each with its own repo key", async () => {
    const user = userEvent.setup();
    state.branches = [
      integration({ repo_key: "k-app", base_root: "D:/work/app" }),
      integration({ repo_key: "k-lib", base_root: "D:/work/lib", commits: 1 }),
      integration({ repo_key: "k-old", base_root: "D:/work/old", state: "applied" }),
    ];
    state.outcomes = [{ status: "workspace_conflict", files: ["x"] }];
    render(<IntegrationBranchBar threadId="t1" active />);
    // 多仓库时胶囊上没有快捷操作：点开泡泡，每个仓库一行、各带「应用」。
    const chip = await screen.findByTestId("integration-branch-chip");
    expect(within(chip).queryByTestId("integration-apply")).toBeNull();
    expect(chip).toHaveTextContent("app");
    await user.click(within(chip).getByRole("button", { expanded: false }));
    await waitFor(() => expect(screen.getAllByTestId("integration-branch")).toHaveLength(2));
    expect(screen.getAllByTestId("integration-repo").map((node) => node.textContent)).toEqual([
      "app",
      "lib",
    ]);
    await user.click(screen.getAllByTestId("integration-apply")[1]);
    expect(invokeCmd).toHaveBeenCalledWith(
      "subagent_integration_apply",
      applyArgs(false, null, "k-lib"),
    );
  });

  it("hides the repo label when only one repo is waiting", async () => {
    render(<IntegrationBranchBar threadId="t1" active />);
    expect(await screen.findByTestId("integration-apply")).toBeInTheDocument();
    expect(screen.queryByTestId("integration-repo")).toBeNull();
  });

  it("blocks applying while a merge conflict waits for a subagent", async () => {
    state.branches = [integration({ pending_merge: "t1" })];
    render(<IntegrationBranchBar threadId="t1" active />);
    expect(await screen.findByTestId("integration-apply")).toBeDisabled();
    expect(screen.getByText("integration.pending")).toBeInTheDocument();
  });
});
