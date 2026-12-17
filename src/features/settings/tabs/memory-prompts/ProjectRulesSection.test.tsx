import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleFile, WorkspaceStateResponse } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { CommandError } from "../../../../platform/invoke";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { ProjectRulesSection } from "./ProjectRulesSection";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: invokeCmdMock,
}));

function rule(relativePath: string, extra: Partial<RuleFile> = {}): RuleFile {
  return {
    memberId: "ws-a",
    memberName: "Desktop",
    relativePath,
    scopeRoot: "",
    deprecated: false,
    editable: true,
    effective: true,
    byteCount: 4,
    contentHash: `sha256:${relativePath}`,
    ...extra,
  };
}

const LIST = {
  members: [{ memberId: "ws-a", memberName: "Desktop", remote: false }],
  files: [
    rule("AGENTS.md"),
    rule("services/AGENTS.md", { effective: false }),
    rule("agent.md", { deprecated: true, editable: false, effective: false }),
  ],
  complete: true,
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockImplementation(async (cmd: string, args: { relativePath?: string }) => {
    if (cmd === CMD.PROJECT_RULES_LIST) return LIST;
    if (cmd === CMD.PROJECT_RULES_READ) {
      return args.relativePath === "new/AGENTS.md"
        ? { exists: false, content: "", contentHash: "sha256:empty" }
        : { exists: true, content: "old rules", contentHash: `sha256:${args.relativePath}` };
    }
    if (cmd === CMD.PROJECT_RULES_WRITE) return { exists: true, content: "x", contentHash: "h2" };
    return undefined;
  });
  useWorkspaceStore.setState({
    state: {
      active_workspace: { uuid: "ws-a" },
      workspaces: [{ uuid: "ws-a", name: "Desktop" }],
    } as unknown as WorkspaceStateResponse,
  });
});

describe("ProjectRulesSection", () => {
  it("lists rule files of the active project with their status", async () => {
    render(<ProjectRulesSection onError={vi.fn()} />);
    const rows = await screen.findAllByTestId("rule-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("生效")).toBeInTheDocument();
    expect(within(rows[1]).getByText("未生效")).toBeInTheDocument();
    expect(within(rows[2]).getByText("旧文件名 · 只读")).toBeInTheDocument();
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.PROJECT_RULES_LIST, { workspaceUuid: "ws-a" });
  });

  it("saves an edit with the hash read when the file was opened", async () => {
    render(<ProjectRulesSection onError={vi.fn()} />);
    const rows = await screen.findAllByTestId("rule-row");
    await userEvent.click(within(rows[0]).getByRole("button", { name: "打开" }));
    const editor = await screen.findByTestId("rule-editor");
    const text = within(editor).getByLabelText("AGENTS.md");
    await userEvent.clear(text);
    await userEvent.type(text, "new rules");
    await userEvent.click(within(editor).getByRole("button", { name: "保存" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.PROJECT_RULES_WRITE,
      expect.objectContaining({
        workspaceUuid: "ws-a",
        memberId: "ws-a",
        relativePath: "AGENTS.md",
        content: "new rules",
        expectedHash: "sha256:AGENTS.md",
      }),
    );
  });

  it("opens legacy files read-only without a save button", async () => {
    render(<ProjectRulesSection onError={vi.fn()} />);
    const rows = await screen.findAllByTestId("rule-row");
    await userEvent.click(within(rows[2]).getByRole("button", { name: "打开" }));
    const editor = await screen.findByTestId("rule-editor");
    expect(within(editor).getByLabelText("agent.md")).toHaveAttribute("readonly");
    expect(within(editor).queryByRole("button", { name: "保存" })).not.toBeInTheDocument();
  });

  it("creates a new file with a null expected hash and reports conflicts", async () => {
    const onError = vi.fn();
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.PROJECT_RULES_LIST) return LIST;
      if (cmd === CMD.PROJECT_RULES_READ) return { exists: false, content: "", contentHash: "e" };
      if (cmd === CMD.PROJECT_RULES_WRITE) {
        throw new CommandError({
          code: "PROJECT_RULES_CONFLICT",
          message: "changed",
          retryable: false,
        });
      }
      return undefined;
    });
    render(<ProjectRulesSection onError={onError} />);
    await screen.findAllByTestId("rule-row");
    const path = screen.getByLabelText("规则文件路径，如 services/api/AGENTS.md");
    await userEvent.clear(path);
    await userEvent.type(path, "new/AGENTS.md");
    await userEvent.click(screen.getByRole("button", { name: "新建 / 打开" }));
    const editor = await screen.findByTestId("rule-editor");
    await userEvent.type(within(editor).getByLabelText("new/AGENTS.md"), "rules");
    await userEvent.click(within(editor).getByRole("button", { name: "保存" }));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.PROJECT_RULES_WRITE,
      expect.objectContaining({ relativePath: "new/AGENTS.md", expectedHash: null }),
    );
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("未保存")));
  });
});
