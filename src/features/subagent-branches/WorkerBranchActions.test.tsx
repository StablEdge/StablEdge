import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchView } from "../../generated/commands";
import type { WorkerInfo } from "../../entities/chat/types";
import { WorkerBranchActions } from "./WorkerBranchActions";
import { useSubagentBranchStore } from "./subagentBranchStore";

const state = vi.hoisted(() => ({ branches: [] as BranchView[] }));
const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, args?: unknown) => {
    const name = (args as { name?: string } | undefined)?.name;
    if (cmd === "subagent_branch_list") return { branches: state.branches };
    if (cmd === "subagent_branch_diff") {
      return { name, branch: "b", baseCommit: "0", patch: "+hello", truncated: true };
    }
    if (cmd === "subagent_branch_merge") {
      state.branches = state.branches.map((b) => (b.name === name ? { ...b, state: "merged" } : b));
      return { status: "merged", name, integration: "i", commits: 3, diff_stat: "" };
    }
    if (cmd === "subagent_branch_delete") {
      state.branches = state.branches.filter((b) => b.name !== name);
      return { name, branch: "b" };
    }
    return null;
  }),
);
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));

function task(overrides: Partial<BranchView> = {}): BranchView {
  return {
    name: "fix-login",
    branch: "stabledge/abc/fix-login",
    kind: "task",
    repo_key: "repo-key",
    state: "open",
    slot_state: "held",
    base_commit: "0123456789ab",
    base_branch: "main",
    base_root: "D:/repo",
    commits: 1,
    diff_stat: "",
    pending_merge: null,
    shadow: false,
    ...overrides,
  };
}

const WORKER: WorkerInfo = {
  id: "w1",
  title: "fix",
  status: "done",
  parentThreadId: "t1",
  branch: "fix-login",
};

beforeEach(() => {
  invokeCmd.mockClear();
  state.branches = [task()];
  useSubagentBranchStore.setState({ branchesByThread: { t1: state.branches } });
});

describe("WorkerBranchActions", () => {
  it("shows the inline patch on view diff", async () => {
    const user = userEvent.setup();
    render(<WorkerBranchActions worker={WORKER} />);
    await user.click(screen.getByTestId("branch-diff"));
    expect(invokeCmd).toHaveBeenCalledWith("subagent_branch_diff", {
      threadId: "t1",
      name: "fix-login",
    });
    expect(await screen.findByTestId("branch-diff-patch")).toHaveTextContent("+hello");
    expect(screen.getByTestId("branch-diff-patch")).toHaveTextContent("branch.diffTruncated");
  });

  it("merges into the integration branch and then shows it as merged", async () => {
    const user = userEvent.setup();
    render(<WorkerBranchActions worker={WORKER} />);
    await user.click(screen.getByTestId("branch-merge"));
    expect(invokeCmd).toHaveBeenCalledWith("subagent_branch_merge", {
      threadId: "t1",
      name: "fix-login",
      strategy: null,
      scopeToken: "scope",
    });
    expect(await screen.findByText("branch.state.merged")).toBeInTheDocument();
    expect(screen.queryByTestId("branch-merge")).toBeNull();
  });

  it("asks for a second click before discarding", async () => {
    const user = userEvent.setup();
    render(<WorkerBranchActions worker={WORKER} />);
    await user.click(screen.getByTestId("branch-discard"));
    expect(invokeCmd).not.toHaveBeenCalledWith("subagent_branch_delete", expect.anything());
    await user.click(screen.getByTestId("branch-discard"));
    expect(invokeCmd).toHaveBeenCalledWith("subagent_branch_delete", {
      threadId: "t1",
      name: "fix-login",
      scopeToken: "scope",
    });
    expect(await screen.findByText("branch.gone")).toBeInTheDocument();
  });

  it("locks merge and discard while a subagent still runs on the branch", async () => {
    state.branches = [task({ slot_state: "busy" })];
    useSubagentBranchStore.setState({ branchesByThread: { t1: state.branches } });
    render(<WorkerBranchActions worker={{ ...WORKER, status: "running" }} />);
    await waitFor(() => expect(screen.getByTestId("branch-merge")).toBeDisabled());
    expect(screen.getByTestId("branch-discard")).toBeDisabled();
  });
});
