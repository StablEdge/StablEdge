import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../platform/commands";
import { TAURI_EVENT } from "../../platform/events";

type DropEvent = { payload?: { paths?: string[]; position?: { x: number; y: number } } };
const invokeCmd = vi.hoisted(() => vi.fn());
const pickFilePaths = vi.hoisted(() => vi.fn());
const dropTarget = vi.hoisted(() => ({ element: null as Element | null }));
const listeners = vi.hoisted(() => new Map<string, (event: DropEvent) => void>());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/dialog", () => ({ pickFilePaths }));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenTauriEvent: vi.fn(async (event: string, handler: (event: DropEvent) => void) => {
    listeners.set(event, handler);
    return vi.fn();
  }),
}));
vi.mock("../../platform/dragPosition", () => ({
  elementFromTauriDropPosition: () => dropTarget.element,
}));

import type { KnowledgeListing } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { RoleEditorDialog } from "./RoleEditor";
import { TEAM_KNOWLEDGE_FULL } from "./constants";
import { fileBadge, filterKnowledgeFiles } from "./roleKnowledge";
import { seedLibrary, testRole } from "./teamTestHost";

const ROLE = testRole("coder", "程序员");
const MB = 1024 * 1024;

function listing(names: string[]): KnowledgeListing {
  return {
    dir: "D:/root/team/roles/coder/knowledge",
    files: names.map((name) => ({
      name,
      size: MB,
      modifiedAt: 10,
      readable: name.endsWith(".pdf") ? false : true,
    })),
    totalBytes: names.length * MB,
    maxFiles: 200,
    maxFileBytes: 20 * MB,
    maxTotalBytes: 500 * MB,
  };
}

function host(importResult: () => Promise<KnowledgeListing>) {
  invokeCmd.mockImplementation((cmd: string) => {
    if (cmd === CMD.TEAM_ROLE_KNOWLEDGE_LIST)
      return Promise.resolve(listing(["规范.md", "扫描件.pdf"]));
    if (cmd === CMD.TEAM_ROLE_KNOWLEDGE_IMPORT) return importResult();
    if (cmd === CMD.TEAM_ROLE_KNOWLEDGE_DELETE) return Promise.resolve(listing(["扫描件.pdf"]));
    if (cmd === CMD.FS_REVEAL_IN_EXPLORER) return Promise.resolve(null);
    return Promise.reject(new Error(cmd));
  });
}

const openTab = async () => {
  const tab = () => screen.getByRole("tab", { name: /agentTeam.roleTab.knowledge/ });
  await waitFor(() => expect(tab()).toHaveTextContent("2"));
  fireEvent.click(tab());
};

describe("角色编辑器的资料页签", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    pickFilePaths.mockReset();
    listeners.clear();
    dropTarget.element = null;
    seedLibrary([ROLE], []);
  });

  it("列出文件，读不出文字的标出来，可以在文件夹中显示", async () => {
    host(() => Promise.resolve(listing([])));
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openTab();
    const [md, pdf] = screen.getAllByRole("listitem");
    expect(within(md).queryByText("agentTeam.knowledge.unreadable")).toBeNull();
    expect(within(pdf).getByText("agentTeam.knowledge.unreadable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.knowledge.reveal" }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_REVEAL_IN_EXPLORER, {
      path: "D:/root/team/roles/coder/knowledge",
    });
  });

  it("选择文件上传后刷新列表，超出上限时提示", async () => {
    let imported = 0;
    host(() => {
      imported += 1;
      return imported === 1
        ? Promise.resolve(listing(["规范.md", "扫描件.pdf", "新.docx"]))
        : Promise.reject(
            new CommandError({ code: TEAM_KNOWLEDGE_FULL, message: "x", retryable: false }),
          );
    });
    pickFilePaths.mockResolvedValue(["C:/in/新.docx"]);
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openTab();
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.knowledge.pick" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.TEAM_ROLE_KNOWLEDGE_IMPORT,
      expect.objectContaining({ roleId: ROLE.id, paths: ["C:/in/新.docx"] }),
    );
    fireEvent.click(screen.getByRole("button", { name: "agentTeam.knowledge.pick" }));
    expect(await screen.findByText("agentTeam.knowledge.full")).toBeInTheDocument();
  });

  it("只接住落在投放区里的拖入", async () => {
    host(() => Promise.resolve(listing(["规范.md", "扫描件.pdf", "拖入.md"])));
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openTab();
    await waitFor(() => expect(listeners.has(TAURI_EVENT.DRAG_DROP)).toBe(true));
    const drop = (paths: string[]) =>
      act(() =>
        listeners.get(TAURI_EVENT.DRAG_DROP)?.({ payload: { paths, position: { x: 1, y: 1 } } }),
      );
    drop(["C:/elsewhere.md"]);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.TEAM_ROLE_KNOWLEDGE_IMPORT, expect.anything());
    const zone = document.querySelector("[data-fs-dropzone]");
    dropTarget.element = zone;
    drop(["C:/拖入.md"]);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
  });

  it("删除要再确认", async () => {
    host(() => Promise.resolve(listing([])));
    render(<RoleEditorDialog role={ROLE} isNew={false} onClose={() => {}} />);
    await openTab();
    const [md] = screen.getAllByRole("listitem");
    fireEvent.click(within(md).getByRole("button", { name: "agentTeam.knowledge.delete" }));
    fireEvent.click(within(md).getByRole("button", { name: "agentTeam.common.delete" }));
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.TEAM_ROLE_KNOWLEDGE_DELETE,
      expect.objectContaining({ roleId: ROLE.id, name: "规范.md" }),
    );
  });

  it("按文件名筛选，扩展名做角标", () => {
    const files = listing(["编码规范.md", "支付接口.pdf"]).files;
    expect(filterKnowledgeFiles(files, "接口").map((f) => f.name)).toEqual(["支付接口.pdf"]);
    expect(fileBadge("发布流程.docx")).toBe("DOCX");
    expect(fileBadge("Makefile")).toBe("");
  });
});
