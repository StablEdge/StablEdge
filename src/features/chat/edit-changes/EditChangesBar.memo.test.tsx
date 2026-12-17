/**
 * 输入框按键会让整个停靠区（ThreadComposerDock）重渲染；改动栏、文件行、批次列表 memo 后
 * 应全部跳过，只在本对话的改动列表或自身状态变化时渲染，且只重画真正变了的那一行。
 */
import { useState, type ComponentProps } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LucideProps } from "../../../shared/ui/icons";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditBatch, EditChange } from "../../../generated/commands";
import { useChatStore } from "../../../stores/chatStore";
import { useEditChangesStore } from "../../../stores/editChangesStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { EditChangesBar } from "./EditChangesBar";

const renders = vi.hoisted(() => ({ bar: 0, batchRows: 0, rows: [] as string[] }));
const state = vi.hoisted(() => ({
  changes: [] as EditChange[],
  batches: [] as EditBatch[],
}));
const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "edit_changes_list") return state.changes;
    if (cmd === "edit_batches_list") return state.batches;
    if (cmd === "edit_changes_undo") return { restored: 1, failed: [] };
    return null;
  }),
);
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../chat-peek/openFromChat", () => ({
  openChatFile: vi.fn(() => Promise.resolve()),
  wantsDirectOpen: (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey,
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../../stores/streamHandlers/fileRefresh", () => ({
  scheduleFileMutationRefresh: vi.fn(),
}));
vi.mock("../../../components/editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
// 每个文件行渲染一次文件图标：按文件名记下哪些行重渲染了。
vi.mock("../../../components/fileIcons/FileIcon", () => ({
  FileIcon: ({ fileName }: { fileName: string }) => {
    renders.rows.push(fileName);
    return null;
  },
}));
// 改动栏每渲染一次画一个胶囊。
vi.mock("../dock-chips/DockChip", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../dock-chips/DockChip")>();
  return {
    ...actual,
    DockChip: (props: ComponentProps<typeof actual.DockChip>) => {
      renders.bar += 1;
      return <actual.DockChip {...props} />;
    },
  };
});
// 批次列表每一行画一个批次图标。
vi.mock("../../../shared/ui/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/ui/icons")>();
  return {
    ...actual,
    Layers: (props: LucideProps) => {
      renders.batchRows += 1;
      return <actual.Layers {...props} />;
    },
  };
});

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
    churnAdded: 5,
    churnRemoved: 0,
    binary: false,
  },
];
const BATCHES: EditBatch[] = [
  { id: "apply-1", label: "stabledge/abc/integration", createdAtMs: 1, paths: ["D:/p/src/new.ts"] },
];
const TYPED = ["撤", "撤销", "撤销这个", "撤销这个改动"];
const EDITED_ADDED = 9;

/** 与 ThreadComposerDock 一样：改动栏只拿到 threadId / active 两个原始值，输入框状态在上层。 */
function ComposerHarness() {
  const [rawText, setRawText] = useState("");
  return (
    <div>
      <textarea
        aria-label="composer"
        value={rawText}
        onChange={(event) => setRawText(event.target.value)}
      />
      <EditChangesBar threadId="t1" active />
    </div>
  );
}

async function renderExpanded() {
  const user = userEvent.setup();
  render(<ComposerHarness />);
  await user.click(await screen.findByText("changes.files"));
  expect(screen.getAllByTestId("edit-change-row")).toHaveLength(CHANGES.length);
  expect(screen.getAllByTestId("edit-batch-row")).toHaveLength(BATCHES.length);
  return user;
}

function snapshotRenders() {
  return { bar: renders.bar, batchRows: renders.batchRows, rows: renders.rows.length };
}

beforeEach(() => {
  invokeCmd.mockClear();
  state.changes = [...CHANGES];
  state.batches = [...BATCHES];
  renders.bar = 0;
  renders.batchRows = 0;
  renders.rows.length = 0;
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
  useChatStore.setState({ streamingByThread: {} } as never);
  useUiPreferences.setState({ values: {} });
});

describe("EditChangesBar memo", () => {
  it("输入框按键（父组件 rawText 变化）不重渲染改动栏、文件行与批次列表", async () => {
    await renderExpanded();
    const before = snapshotRenders();
    expect(before.bar).toBeGreaterThan(0);
    expect(before.rows).toBeGreaterThan(0);
    expect(before.batchRows).toBeGreaterThan(0);

    const composer = screen.getByLabelText<HTMLTextAreaElement>("composer");
    for (const text of TYPED) fireEvent.change(composer, { target: { value: text } });

    expect(composer.value).toBe(TYPED[TYPED.length - 1]);
    expect(snapshotRenders()).toEqual(before);
  });

  it("只有一个文件的统计变化时，只重渲染那一行，批次列表不动", async () => {
    await renderExpanded();
    const before = snapshotRenders();
    const current = useEditChangesStore.getState().changesByThread.t1;
    expect(current).toHaveLength(CHANGES.length);

    act(() => {
      useEditChangesStore.setState((s) => ({
        changesByThread: {
          ...s.changesByThread,
          t1: [current[0], { ...current[1], added: EDITED_ADDED }],
        },
      }));
    });

    expect(renders.bar).toBe(before.bar + 1);
    expect(renders.rows.slice(before.rows)).toEqual(["new.ts"]);
    expect(renders.batchRows).toBe(before.batchRows);
    expect(screen.getByText(`+${EDITED_ADDED}`)).toBeInTheDocument();
  });

  it("行按钮经稳定回调按本行路径撤销", async () => {
    const user = await renderExpanded();

    await user.click(screen.getAllByRole("button", { name: "changes.undo" })[1]);

    expect(invokeCmd).toHaveBeenCalledWith("edit_changes_undo", {
      threadId: "t1",
      paths: ["D:/p/src/new.ts"],
      scopeToken: "scope",
    });
  });
});
