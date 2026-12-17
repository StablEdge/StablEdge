import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { ArtifactCardWithMenu } from "./ArtifactCardWithMenu";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope",
}));

const EDITORS = [
  { id: "vscode", name: "VS Code", extensions: [] },
  { id: "word", name: "Word", extensions: ["docx"] },
  { id: "excel", name: "Excel", extensions: ["xlsx"] },
];

beforeAll(async () => {
  await initI18n("zh-CN");
});

function renderCard(source: string) {
  return render(
    <ArtifactCardWithMenu
      item={{
        id: "out-1",
        fileName: "报告.docx",
        storedPath: "D:\\out\\报告.docx",
        fileSize: 10,
        threadId: "thread-1",
        source,
      }}
    />,
  );
}

describe("ArtifactCardWithMenu", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset().mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_LIST_EXTERNAL_EDITORS) return EDITORS;
      if (cmd === CMD.AGENT_OUTPUT_DELETE) return { file_deleted: true };
      return undefined;
    });
    useArtifactOutputStore.setState({ panelHolds: 0, items: [] } as never);
  });

  it("offers suffix-matched apps and holds the panel while open", async () => {
    renderCard("generated");
    fireEvent.contextMenu(screen.getByRole("button", { name: /报告\.docx/ }));

    // 外部程序项与其它入口共用打开方式菜单，文案就是程序名。
    expect(await screen.findByRole("menuitem", { name: "Word" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "VS Code" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Excel" })).not.toBeInTheDocument();
    // docx 默认在应用内打开：内置编辑器项排第一并带「默认」徽标。
    const builtin = screen.getByRole("menuitem", { name: /^内置编辑器/ });
    expect(builtin).toHaveAttribute("data-default", "true");
    expect(screen.getAllByRole("menuitem")[0]).toBe(builtin);
    for (const name of ["系统默认程序打开", "在文件夹中显示", "另存为…", "删除"]) {
      expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
    }
    expect(
      screen.getByRole("menuitemcheckbox", { name: "设为 .docx 文件的默认打开方式" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(useArtifactOutputStore.getState().panelHolds).toBe(1);
    // 产物面板本身是 z-[80]，菜单必须走浮层默认层级才能盖在它上面。
    expect(Number(screen.getByRole("menu").style.zIndex)).toBeGreaterThan(80);
  });

  it("confirms before deleting and explains whether the file goes too", async () => {
    const user = userEvent.setup();
    renderCard("reference");
    fireEvent.contextMenu(screen.getByRole("button", { name: /报告\.docx/ }));
    await user.click(await screen.findByRole("menuitem", { name: "删除" }));

    expect(screen.getByText(/原文件保留在磁盘上/)).toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_OUTPUT_DELETE, expect.anything());
    await user.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_OUTPUT_DELETE, {
        id: "out-1",
        scopeToken: "scope",
      }),
    );
    await waitFor(() => expect(useArtifactOutputStore.getState().panelHolds).toBe(0));
  });

  it("warns that the file itself is deleted for generated outputs, and cancel keeps it", async () => {
    const user = userEvent.setup();
    renderCard("generated");
    fireEvent.contextMenu(screen.getByRole("button", { name: /报告\.docx/ }));
    await user.click(await screen.findByRole("menuitem", { name: "删除" }));

    expect(screen.getByText(/将删除文件/)).toBeInTheDocument();
    expect(screen.queryByText(/原文件保留在磁盘上/)).not.toBeInTheDocument();
    // 标题栏的关闭按钮也叫「取消」（只是 aria-label），这里点底部带字的那个。
    await user.click(screen.getByText("取消", { selector: "button" }));

    expect(screen.queryByText(/将删除文件/)).not.toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_OUTPUT_DELETE, expect.anything());
  });
});
