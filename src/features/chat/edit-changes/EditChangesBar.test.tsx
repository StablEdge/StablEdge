import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditBatch, EditChange } from "../../../generated/commands";
import { useChatStore } from "../../../stores/chatStore";
import { useEditChangesStore } from "../../../stores/editChangesStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../../open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../../open-with/openWithPrefs";
import { EditChangesBar } from "./EditChangesBar";

const state = vi.hoisted(() => ({
  changes: [] as EditChange[],
  failed: [] as string[],
  batches: [] as EditBatch[],
}));
const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "edit_changes_list") return state.changes;
    if (cmd === "edit_batches_list") return state.batches;
    if (cmd === "edit_batch_undo") {
      state.batches = [];
      state.changes = state.changes.filter((change) => change.path !== "D:/p/src/new.ts");
      return { restored: 1, failed: [] };
    }
    if (cmd === "edit_change_diff") return { original: "a\n", modified: "b\n" };
    if (cmd === "edit_changes_undo") {
      if (state.failed.length === 0) state.changes = [];
      return { restored: state.failed.length ? 0 : 1, failed: state.failed };
    }
    if (cmd === "edit_changes_keep") {
      state.changes = [];
      return 1;
    }
    return null;
  }),
);
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../chat-peek/openFromChat", () => ({
  openChatFile,
  wantsDirectOpen: (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey,
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../../stores/streamHandlers/fileRefresh", () => ({
  scheduleFileMutationRefresh: vi.fn(),
}));
vi.mock("../../../components/editor/MiniMonacoDiff", () => ({
  MiniMonacoDiff: ({ modified, firstLine }: { modified: string; firstLine?: number }) => (
    <div data-testid="mini-diff" data-first-line={firstLine}>
      {modified}
    </div>
  ),
}));

const CHANGES: EditChange[] = [
  {
    path: "D:/p/src/a.ts",
    kind: "modified",
    added: 3,
    removed: 1,
    churnAdded: 3,
    churnRemoved: 1,
    binary: false,
  },
  {
    path: "D:/p/src/new.ts",
    kind: "created",
    added: 5,
    removed: 0,
    churnAdded: 7,
    churnRemoved: 2,
    binary: false,
  },
];

beforeEach(() => {
  invokeCmd.mockClear();
  openChatFile.mockClear();
  state.changes = [...CHANGES];
  state.failed = [];
  state.batches = [];
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
  useChatStore.setState({ streamingByThread: {} } as never);
  useUiPreferences.setState({ values: {} });
});

describe("EditChangesBar", () => {
  it("shows nothing when the thread has no changes", async () => {
    state.changes = [];
    const { container } = render(<EditChangesBar threadId="t1" active />);
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("edit_changes_list", { threadId: "t1" }),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("summarises the thread's changed files and totals", async () => {
    render(<EditChangesBar threadId="t1" active />);
    expect(await screen.findByText("changes.files")).toBeInTheDocument();
    expect(screen.getByText("+8")).toBeInTheDocument();
    expect(screen.getByText("-1")).toBeInTheDocument();
  });

  it("shows only net line changes, never the running churn", async () => {
    const user = userEvent.setup();
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByText("changes.files"));
    const rows = screen.getAllByTestId("edit-change-row");
    expect(within(rows[1]).getByText("+5")).toBeInTheDocument();
    expect(within(rows[1]).queryByText("+7")).toBeNull();
    expect(within(rows[1]).queryByText("-2")).toBeNull();
  });

  it("undoes every change for this thread and refreshes the list", async () => {
    const user = userEvent.setup();
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByRole("button", { name: "changes.undoAll" }));

    expect(invokeCmd).toHaveBeenCalledWith("edit_changes_undo", {
      threadId: "t1",
      paths: null,
      scopeToken: "scope",
    });
    await waitFor(() => expect(screen.queryByTestId("edit-changes")).not.toBeInTheDocument());
  });

  it("keeps a single file from the expanded list and shows its full diff", async () => {
    const user = userEvent.setup();
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByText("changes.files"));
    expect(screen.getAllByTestId("edit-change-row")).toHaveLength(2);

    await user.click(screen.getAllByTitle("changes.showDiff")[0]);
    expect(await screen.findByTestId("mini-diff")).toHaveAttribute("data-first-line", "1");

    await user.click(screen.getAllByRole("button", { name: "changes.keep" })[0]);
    expect(invokeCmd).toHaveBeenCalledWith("edit_changes_keep", {
      threadId: "t1",
      paths: ["D:/p/src/a.ts"],
      scopeToken: "scope",
    });
  });

  it("opens a changed file through the peek-aware entry and offers external apps", async () => {
    const user = userEvent.setup();
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByText("changes.files"));
    const row = screen.getAllByTestId("edit-change-row")[0];
    expect(within(row).getByTestId("file-card-open-menu")).toBeInTheDocument();

    await user.click(within(row).getByTitle("D:/p/src/a.ts"));
    expect(openChatFile).toHaveBeenCalledWith("D:/p/src/a.ts", { direct: false });
  });

  it("opens a changed file by the default-open setting, Ctrl-click still forces in-app", async () => {
    const user = userEvent.setup();
    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), exts: { ts: "system" } }),
      },
    });
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByText("changes.files"));
    const row = screen.getAllByTestId("edit-change-row")[0];

    await user.click(within(row).getByTitle("D:/p/src/a.ts"));
    expect(invokeCmd).toHaveBeenCalledWith("fs_open_path", { path: "D:/p/src/a.ts" });
    expect(openChatFile).not.toHaveBeenCalled();

    await user.keyboard("{Control>}");
    await user.click(within(row).getByTitle("D:/p/src/a.ts"));
    await user.keyboard("{/Control}");
    expect(openChatFile).toHaveBeenCalledWith("D:/p/src/a.ts", { range: undefined, direct: true });
  });

  it("locks undo and keep while the answer is streaming", async () => {
    useChatStore.setState({
      streamingByThread: { t1: { turnId: "t", streamId: "s" } },
    } as never);
    render(<EditChangesBar threadId="t1" active />);
    expect(await screen.findByRole("button", { name: "changes.undoAll" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "changes.keepAll" })).toBeDisabled();
  });

  it("undoes one applied batch as a whole", async () => {
    const user = userEvent.setup();
    state.batches = [
      {
        id: "apply-1",
        label: "stabledge/abc/integration",
        createdAtMs: 1,
        paths: ["D:/p/src/new.ts"],
      },
      { id: "apply-0", label: "fully overwritten", createdAtMs: 0, paths: [] },
    ];
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByText("changes.files"));
    const rows = screen.getAllByTestId("edit-batch-row");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("stabledge/abc/integration")).toBeInTheDocument();

    await user.click(within(rows[0]).getByRole("button", { name: "changes.undoBatch" }));
    expect(invokeCmd).toHaveBeenCalledWith("edit_batch_undo", {
      threadId: "t1",
      batchId: "apply-1",
      paths: null,
      scopeToken: "scope",
    });
    await waitFor(() => expect(screen.queryByTestId("edit-batch-row")).not.toBeInTheDocument());
    expect(screen.getAllByTestId("edit-change-row")).toHaveLength(1);
  });

  it("reports files that could not be undone", async () => {
    const user = userEvent.setup();
    state.failed = ["D:/p/src/a.ts"];
    render(<EditChangesBar threadId="t1" active />);
    await user.click(await screen.findByRole("button", { name: "changes.undoAll" }));
    expect(await screen.findByText("changes.undoFailed")).toBeInTheDocument();
    expect(screen.getByTestId("edit-changes")).toBeInTheDocument();
  });
});
