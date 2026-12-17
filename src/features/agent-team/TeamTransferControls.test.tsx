import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
const pickFilePath = vi.hoisted(() => vi.fn());
const pickSaveFilePath = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/dialog", () => ({ pickFilePath, pickSaveFilePath }));

import { RoleCard } from "./RoleCard";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { seedLibrary, testRole } from "./teamTestHost";
import { TRANSFER_READ_MAX_BYTES, transferFileName } from "./teamTransferFile";
import { buildRoleExport, serializeTransfer } from "./teamTransferFormat";
import { TransferExportButton, TransferImportButton } from "./TeamTransferControls";

const initial = useTeamLibraryStore.getState();

function hostWith(fileText: string, truncated = false) {
  invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd === CMD.FS_READ_TEXT_HEAD) {
      return Promise.resolve({ text: fileText, truncated, total_size: fileText.length });
    }
    if (cmd === CMD.TEAM_ROLE_SAVE) {
      return Promise.resolve({ ...(args.role as object), id: "imported-1" });
    }
    return Promise.resolve(undefined);
  });
}

async function importAndOpenResult() {
  render(<TransferImportButton />);
  fireEvent.click(screen.getByText("agentTeam.roles.import"));
  return screen.findByTestId("team-import-result");
}

beforeEach(() => {
  invokeCmd.mockReset();
  pickFilePath.mockReset().mockResolvedValue("D:/in/role.json");
  pickSaveFilePath.mockReset().mockResolvedValue("D:/out/role.json");
  useTeamLibraryStore.setState(initial, true);
  seedLibrary([testRole("x", "程序员")], []);
});

describe("TeamTransferControls", () => {
  it("导入：有界读文件，重名改名，缺失能力在结果和角色卡上标出", async () => {
    const role = { ...testRole("r", "程序员"), tools: ["text_file", "mystery_tool"] };
    hostWith(serializeTransfer(buildRoleExport(role)));
    const result = await importAndOpenResult();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_READ_TEXT_HEAD, {
      path: "D:/in/role.json",
      maxBytes: TRANSFER_READ_MAX_BYTES,
    });
    expect(within(result).getByText("agentTeam.transfer.resultRoles")).toBeInTheDocument();
    expect(within(result).getByText("agentTeam.transfer.renamed")).toBeInTheDocument();
    expect(within(result).getByText("agentTeam.transfer.missingTitle")).toBeInTheDocument();
    expect(within(result).getByText("agentTeam.transfer.missingTools")).toBeInTheDocument();

    const imported = useTeamLibraryStore.getState().roles.find((item) => item.id === "imported-1");
    expect(imported?.name).toBe("程序员 (2)");
    render(<RoleCard role={imported!} teamCount={0} onOpen={() => {}} />);
    expect(screen.getAllByText("agentTeam.transfer.missingTitle")).toHaveLength(2);
  });

  it("非法文件给出明确提示，不写角色库", async () => {
    hostWith("not json");
    const result = await importAndOpenResult();
    expect(within(result).getByText("agentTeam.transfer.error.json")).toBeInTheDocument();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.TEAM_ROLE_SAVE, expect.anything());
  });

  it("文件过大时不解析，直接提示", async () => {
    hostWith("{", true);
    const result = await importAndOpenResult();
    expect(within(result).getByText("agentTeam.transfer.error.fileTooLarge")).toBeInTheDocument();
  });

  it("取消选择文件时什么都不做", async () => {
    pickFilePath.mockResolvedValue(null);
    render(<TransferImportButton />);
    fireEvent.click(screen.getByText("agentTeam.roles.import"));
    await waitFor(() => expect(pickFilePath).toHaveBeenCalled());
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(screen.queryByTestId("team-import-result")).toBeNull();
  });

  it("导出：按名称给默认文件名，经宿主写出 JSON", async () => {
    invokeCmd.mockResolvedValue(undefined);
    const onError = vi.fn();
    const role = testRole("r", "前端/工程师");
    render(
      <TransferExportButton
        name={role.name}
        build={() => buildRoleExport(role)}
        onError={onError}
      />,
    );
    fireEvent.click(screen.getByText("agentTeam.common.export"));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalled());
    expect(pickSaveFilePath.mock.calls[0][0].defaultPath).toBe("前端_工程师.role.json");
    const [cmd, args] = invokeCmd.mock.calls[0];
    expect(cmd).toBe(CMD.FS_WRITE_TEXT);
    expect(JSON.parse(args.content).roles[0].name).toBe("前端/工程师");
    expect(onError).toHaveBeenLastCalledWith(null);
    expect(transferFileName("  ", "team")).toBe("team.team.json");
  });
});
