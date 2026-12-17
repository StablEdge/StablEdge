import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecretEnvEntry } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { SecretEnvSection } from "./SecretEnvSection";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

function entry(name: string, group: string | null = null, groupId: string | null = null) {
  return {
    name,
    description: "",
    group,
    groupId,
    createdAtMs: 1,
    updatedAtMs: 1,
    available: true,
  } as SecretEnvEntry;
}

/** 「服务器」已满（6 个），「OSS」两个，另有一个未分组。 */
const ENTRIES = [
  ...["A", "B", "C", "D", "E", "F"].map((name) => entry(`SRV_${name}`, "服务器", "g-srv")),
  entry("OSS_ID", "OSS", "g-oss"),
  entry("OSS_SECRET", "OSS", "g-oss"),
  entry("API_KEY"),
];

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  // 列表与各写命令都返回同一份列表（写命令的结果就是最新列表）。
  invokeCmdMock.mockImplementation(async () => ENTRIES);
});

describe("SecretEnvSection 命名组（Q-84）", () => {
  it("按组列出，组标题带成员数与上限，组外变量列在「未分组」", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    const headers = await screen.findAllByTestId("secret-env-group");
    expect(headers).toHaveLength(2);
    expect(headers[0]).toHaveTextContent("服务器");
    expect(headers[0]).toHaveTextContent("6/6");
    expect(headers[1]).toHaveTextContent("2/6");
    expect(screen.getAllByText("未分组").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("secret-env-row")).toHaveLength(ENTRIES.length);
  });

  it("移到组：已满的组置灰，选别的组调移动命令", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    const picker = await screen.findByLabelText("API_KEY 所在的组");
    const full = within(picker).getByRole("option", { name: "服务器（已满）" });
    expect(full).toBeDisabled();
    await userEvent.selectOptions(picker, "OSS");
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_GROUP_MOVE,
        expect.objectContaining({ names: ["API_KEY"], group: "OSS" }),
      ),
    );
  });

  it("组内成员移回未分组时传 null", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    const picker = await screen.findByLabelText("SRV_A 所在的组");
    expect(within(picker).getByRole("option", { name: "服务器" })).toBeEnabled();
    await userEvent.selectOptions(picker, "");
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_GROUP_MOVE,
        expect.objectContaining({ names: ["SRV_A"], group: null }),
      ),
    );
  });

  it("改组名与解散组按组 id 调命令", async () => {
    render(<SecretEnvSection onError={vi.fn()} />);
    const [, oss] = await screen.findAllByTestId("secret-env-group");
    await userEvent.click(within(oss).getByRole("button", { name: "改组名" }));
    const input = within(oss).getByLabelText("组名");
    await userEvent.clear(input);
    await userEvent.type(input, "对象存储{Enter}");
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_GROUP_RENAME,
        expect.objectContaining({ groupId: "g-oss", name: "对象存储" }),
      ),
    );

    await userEvent.click(within(oss).getByRole("button", { name: "解散组" }));
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.SECRET_ENV_GROUP_DISSOLVE,
        expect.objectContaining({ groupId: "g-oss" }),
      ),
    );
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_DELETE, expect.anything());
  });

  it("组已满等错误原样报给设置页", async () => {
    const onError = vi.fn();
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.SECRET_ENV_GROUP_MOVE) {
        throw new Error("SECRET_ENV_GROUP_FULL: 组「OSS」已满");
      }
      return ENTRIES;
    });
    render(<SecretEnvSection onError={onError} />);
    await userEvent.selectOptions(await screen.findByLabelText("API_KEY 所在的组"), "OSS");
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("SECRET_ENV_GROUP_FULL")),
    );
  });
});
