import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MemoryAdminEntry,
  MemoryDeepUsage,
  MemoryKind,
  WorkspaceStateResponse,
} from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { CommandError } from "../../../../platform/invoke";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { MemorySection } from "./MemorySection";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));

function item(
  id: string,
  text: string,
  scope: "user" | "project",
  workspace: string | null,
  tags: string[] = [],
  kind: MemoryKind = "experience",
): MemoryAdminEntry {
  return {
    revision: 1,
    entry: {
      schema_version: 2,
      id,
      scope,
      kind,
      workspace_uuid: workspace,
      title: kind === "experience" ? text : "",
      text,
      tags,
      source: "agent",
      source_ref: null,
      created_at: 1,
      updated_at: 1,
    },
  };
}

const ITEMS = [
  item("m1", "uses Tauri 2", "project", "ws-a", ["arch"]),
  item("m2", "prefers concise answers", "user", null),
];

function listing(items: MemoryAdminEntry[] = ITEMS, deepUsage: MemoryDeepUsage[] = []) {
  return { items, total: items.length, tags: ["arch"], deepUsage };
}

function mockList(page: ReturnType<typeof listing>) {
  invokeCmdMock.mockImplementation(async (cmd: string) =>
    cmd === CMD.MEMORY_LIST ? page : undefined,
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

/** L7：新增表单默认收起，点页顶「新增记忆」展开；表单里的提交按钮叫「添加」。 */
async function openAddForm() {
  await userEvent.click(screen.getByRole("button", { name: "新增记忆" }));
  return screen.getByTestId("memory-add");
}

/** V5：原生 select 换成了 SettingsDropdown，先点开再选项。 */
async function pick(label: string, option: string) {
  await userEvent.click(screen.getByRole("button", { name: label }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

beforeEach(() => {
  invokeCmdMock.mockReset();
  mockList(listing());
  useWorkspaceStore.setState({
    state: {
      workspaces: [{ uuid: "ws-a", name: "Desktop" }],
    } as unknown as WorkspaceStateResponse,
  });
});

describe("MemorySection", () => {
  it("groups entries by account and project, account first", async () => {
    render(<MemorySection onError={vi.fn()} />);
    const groups = await screen.findAllByTestId("memory-group");
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getByText("账号级")).toBeInTheDocument();
    expect(within(groups[1]).getByText("Desktop")).toBeInTheDocument();
    expect(within(groups[1]).getByText("#arch")).toBeInTheDocument();
  });

  it("splits each scope into deep and experience columns with deep usage", async () => {
    mockList(
      listing(
        [
          item("d1", "回复用简体中文", "user", null, [], "deep"),
          item("e1", "发布流程", "user", null),
        ],
        [{ scope: "user", workspaceUuid: null, entries: 1, chars: 7 }],
      ),
    );
    render(<MemorySection onError={vi.fn()} />);
    const deep = await screen.findByTestId("memory-column-deep");
    expect(within(deep).getByText("回复用简体中文")).toBeInTheDocument();
    expect(within(deep).getByTestId("memory-deep-usage")).toHaveTextContent(
      "1 / 20 条，7 / 1,500 字",
    );
    const experience = screen.getByTestId("memory-column-experience");
    const title = within(experience).getByRole("button", { name: "发布流程" });
    expect(title).toHaveAttribute("aria-expanded", "false");
  });

  it("sends the read revision with an edit and replaces the row", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.MEMORY_LIST) return listing();
      if (cmd === CMD.MEMORY_UPDATE) {
        const next = item("m1", "uses Tauri 2.1", "project", "ws-a", ["arch", "rust"]);
        return { ...next, revision: 2 };
      }
      return undefined;
    });
    render(<MemorySection onError={vi.fn()} />);
    await screen.findByText("uses Tauri 2");
    const row = screen.getAllByTestId("memory-row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "编辑" }));
    const title = within(row).getByLabelText("标题");
    await userEvent.clear(title);
    await userEvent.type(title, "uses Tauri 2.1");
    const text = within(row).getByLabelText("记忆内容");
    await userEvent.clear(text);
    await userEvent.type(text, "uses Tauri 2.1");
    const tags = within(row).getByLabelText("标签");
    await userEvent.clear(tags);
    await userEvent.type(tags, "arch，rust");
    await userEvent.click(within(row).getByRole("button", { name: "保存" }));

    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.MEMORY_UPDATE,
      expect.objectContaining({
        id: "m1",
        workspaceUuid: "ws-a",
        expectedRevision: 1,
        kind: null,
        title: "uses Tauri 2.1",
        text: "uses Tauri 2.1",
        tags: ["arch", "rust"],
      }),
    );
    expect(await screen.findByText("uses Tauri 2.1")).toBeInTheDocument();
  });

  it("reloads deep usage after editing deep memory", async () => {
    let saved = false;
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.MEMORY_LIST) {
        const text = saved ? "回复一律用简体中文" : "回复用简体中文";
        return listing(
          [item("d1", text, "user", null, [], "deep")],
          [{ scope: "user", workspaceUuid: null, entries: 1, chars: [...text].length }],
        );
      }
      if (cmd === CMD.MEMORY_UPDATE) {
        saved = true;
        return { ...item("d1", "回复一律用简体中文", "user", null, [], "deep"), revision: 2 };
      }
      return undefined;
    });
    render(<MemorySection onError={vi.fn()} />);
    const row = await screen.findByTestId("memory-row");
    await userEvent.click(within(row).getByRole("button", { name: "编辑" }));
    const text = within(row).getByLabelText("记忆内容");
    await userEvent.clear(text);
    await userEvent.type(text, "回复一律用简体中文");
    await userEvent.click(within(row).getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(screen.getByTestId("memory-deep-usage")).toHaveTextContent("1 / 20 条，9 / 1,500 字"),
    );
  });

  it("reports a revision conflict and reloads", async () => {
    const onError = vi.fn();
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.MEMORY_LIST) return listing();
      if (cmd === CMD.MEMORY_DELETE) {
        throw new CommandError({
          code: "MEMORY_REVISION_CONFLICT",
          message: "changed",
          retryable: false,
        });
      }
      return undefined;
    });
    render(<MemorySection onError={onError} />);
    await screen.findByText("uses Tauri 2");
    const row = screen.getAllByTestId("memory-row")[0];
    await userEvent.click(within(row).getByRole("button", { name: "删除" }));
    await userEvent.click(within(row).getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("已刷新")));
    const lists = invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.MEMORY_LIST);
    expect(lists.length).toBeGreaterThanOrEqual(2);
  });

  it("creates a project memory for the chosen workspace", async () => {
    render(<MemorySection onError={vi.fn()} />);
    await screen.findByText("uses Tauri 2");
    expect(screen.queryByTestId("memory-add")).not.toBeInTheDocument();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText("记忆内容"), "ship on Fridays");
    await pick("保存到", "Desktop");
    await userEvent.click(within(form).getByRole("button", { name: "添加" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.MEMORY_CREATE,
      expect.objectContaining({
        scope: "project",
        workspaceUuid: "ws-a",
        kind: "experience",
        title: null,
        text: "ship on Fridays",
        tags: [],
      }),
    );
    // 添加成功后表单收起。
    await waitFor(() => expect(screen.queryByTestId("memory-add")).not.toBeInTheDocument());
  });

  it("Ctrl+Enter in the content adds; tags are confirmed one by one; cancel collapses", async () => {
    render(<MemorySection onError={vi.fn()} />);
    await screen.findByText("uses Tauri 2");
    let form = await openAddForm();
    await userEvent.type(within(form).getByLabelText("标签"), "git，发布{Enter}");
    const text = within(form).getByLabelText("记忆内容");
    await userEvent.type(text, "first line{Enter}second line");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.MEMORY_CREATE,
      expect.objectContaining({ text: "first line\nsecond line", tags: ["git", "发布"] }),
    );

    await waitFor(() => expect(screen.queryByTestId("memory-add")).not.toBeInTheDocument());
    form = await openAddForm();
    await userEvent.click(within(form).getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("memory-add")).not.toBeInTheDocument();
  });

  it("disables adding deep memory when the scope budget is full", async () => {
    mockList(listing(ITEMS, [{ scope: "user", workspaceUuid: null, entries: 20, chars: 900 }]));
    render(<MemorySection onError={vi.fn()} />);
    await screen.findByText("uses Tauri 2");
    const form = await openAddForm();
    await pick("记忆种类", "深刻记忆");
    await userEvent.type(within(form).getByLabelText("记忆内容"), "回复用简体中文");

    expect(within(form).getByRole("button", { name: "添加" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("深刻记忆已满");
    await pick("保存到", "Desktop");
    expect(within(form).getByRole("button", { name: "添加" })).toBeEnabled();
  });

  it("asks to shorten before promoting an over-long experience", async () => {
    mockList(listing([item("e1", "字".repeat(201), "user", null)]));
    render(<MemorySection onError={vi.fn()} />);
    const row = await screen.findByTestId("memory-row");
    await userEvent.click(within(row).getByRole("button", { name: "设为深刻记忆" }));

    expect(within(row).getByRole("alert")).toHaveTextContent("不超过 200 字");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.MEMORY_UPDATE, expect.anything());
  });

  it("promotes an experience to deep memory", async () => {
    mockList(listing([item("e1", "回复用简体中文", "user", null)]));
    render(<MemorySection onError={vi.fn()} />);
    const row = await screen.findByTestId("memory-row");
    await userEvent.click(within(row).getByRole("button", { name: "设为深刻记忆" }));

    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.MEMORY_UPDATE,
      expect.objectContaining({ id: "e1", kind: "deep", title: null, text: "回复用简体中文" }),
    );
  });

  it("demotes deep memory with a prefilled, editable title", async () => {
    mockList(
      listing(
        [item("d1", "## **发布** 先打 tag。再推送", "user", null, [], "deep")],
        [{ scope: "user", workspaceUuid: null, entries: 1, chars: 20 }],
      ),
    );
    render(<MemorySection onError={vi.fn()} />);
    const row = await screen.findByTestId("memory-row");
    await userEvent.click(within(row).getByRole("button", { name: "转为经验记忆" }));
    const title = within(row).getByLabelText("标题");
    expect(title).toHaveValue("发布 先打 tag");
    await userEvent.clear(title);
    const confirm = within(row).getByRole("button", { name: "确认转换" });
    expect(confirm).toBeDisabled();

    await userEvent.type(title, "发布流程");
    await userEvent.click(confirm);
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.MEMORY_UPDATE,
      expect.objectContaining({ id: "d1", kind: "experience", title: "发布流程" }),
    );
  });

  it("turns host budget errors into the readable hint", async () => {
    const onError = vi.fn();
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.MEMORY_LIST) return listing();
      if (cmd === CMD.MEMORY_CREATE) {
        throw new CommandError({
          code: "MEMORY_DEEP_BUDGET_EXCEEDED",
          message: "MEMORY_DEEP_BUDGET_EXCEEDED: scope uses 20/20 entries",
          retryable: false,
        });
      }
      return undefined;
    });
    render(<MemorySection onError={onError} />);
    await screen.findByText("uses Tauri 2");
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText("记忆内容"), "x");
    await userEvent.click(within(form).getByRole("button", { name: "添加" }));

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("深刻记忆已满")),
    );
  });

  it("filters by scope through the list command", async () => {
    render(<MemorySection onError={vi.fn()} />);
    await screen.findByText("uses Tauri 2");
    await pick("全部范围", "Desktop");
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.MEMORY_LIST, {
        filter: expect.objectContaining({ scope: "project", workspaceUuid: "ws-a" }),
      }),
    );
  });
});
