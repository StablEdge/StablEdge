import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { pickFilePath } from "../../../platform/dialog";
import { McpCredentialMeta, McpCredentialRows } from "./McpCredentialRows";
import {
  assembleValue,
  credentialRowsProblem,
  kindOptions,
  newCredentialRow,
  rowKey,
  rowsFromStatus,
  rowsToInputs,
  withCertFiles,
  withKind,
  type McpCredentialRow,
} from "./mcpCredentialModel";

vi.mock("../../../platform/dialog", () => ({ pickFilePath: vi.fn() }));
const CERT_DIR = "C:\\certs\\";

beforeAll(async () => {
  await initI18n("zh-CN");
});

function Harness({
  initial,
  transport,
  onRemove,
  onRows,
  allowClientCert,
}: {
  initial: McpCredentialRow[];
  transport: string;
  onRemove?: (row: McpCredentialRow) => void;
  onRows?: (rows: McpCredentialRow[]) => void;
  allowClientCert?: boolean;
}) {
  const [rows, setRows] = useState(initial);
  return (
    <McpCredentialRows
      rows={rows}
      transport={transport}
      allowClientCert={allowClientCert}
      onChange={(next) => {
        setRows(next);
        onRows?.(next);
      }}
      onRemove={onRemove}
    />
  );
}

const SAVED = rowsFromStatus([
  {
    key: "API_TOKEN",
    name: "API_TOKEN",
    kind: "env_secret",
    source: "unknown",
    set: true,
    updatedAtMs: null,
  },
]);

describe("McpCredentialRows", () => {
  it("添加项增行、删除按钮减行；新增行删除不回调 onRemove", () => {
    const onRemove = vi.fn();
    render(<Harness initial={[]} transport="stdio" onRemove={onRemove} />);
    expect(screen.queryAllByTestId("mcp-credential-row")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    expect(screen.getAllByTestId("mcp-credential-row")).toHaveLength(2);
    const [first] = screen.getAllByLabelText<HTMLInputElement>("凭据名称");
    fireEvent.change(first, { target: { value: "API_TOKEN" } });
    fireEvent.click(screen.getByRole("button", { name: "删除 API_TOKEN" }));
    expect(screen.getAllByTestId("mcp-credential-row")).toHaveLength(1);
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("已保存行：值不回显、只给「已保存」占位，名称不可改；删除回调 onRemove", () => {
    const onRemove = vi.fn();
    const { container } = render(<Harness initial={SAVED} transport="stdio" onRemove={onRemove} />);
    const value = screen.getByLabelText<HTMLInputElement>("API_TOKEN 的密钥");
    expect(value.type).toBe("password");
    expect(value.value).toBe("");
    expect(value.placeholder).toBe("已保存（重新填写即覆盖）");
    expect(screen.getByLabelText<HTMLInputElement>("凭据名称").disabled).toBe(true);
    expect(container.textContent).toContain("已保存");
    expect(container.textContent).toContain("未知（升级前保存）");
    fireEvent.click(screen.getByRole("button", { name: "删除 API_TOKEN" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ key: "API_TOKEN" }));
  });

  it("远程：首行默认 Bearer，名称固定 Authorization；类型下拉可换成自定义请求头", () => {
    const onRows = vi.fn();
    render(<Harness initial={[]} transport="http" onRows={onRows} />);
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const name = screen.getByLabelText<HTMLInputElement>("凭据名称");
    expect(name.value).toBe("Authorization");
    expect(name.disabled).toBe(true);
    expect(screen.getByText(/只填令牌，保存时组装成 Bearer/)).toBeTruthy();
    const kind = screen.getByLabelText<HTMLSelectElement>("Authorization 的类型");
    const options = Array.from(kind.options).map((option) => option.textContent);
    expect(options).toEqual(["Bearer 令牌", "自定义请求头", "API Key"]);
    // 添加表单不给客户端证书（只在「密钥」页选文件）。
    expect(options).not.toContain("客户端证书 / 私钥文件");
    fireEvent.change(kind, { target: { value: "header" } });
    expect(screen.getByLabelText<HTMLInputElement>("凭据名称").disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const last = onRows.mock.calls.at(-1)?.[0] as McpCredentialRow[];
    // 已有 Authorization 行时，第二行默认自定义请求头。
    expect(last.map((row) => row.kind)).toEqual(["header", "header"]);
  });

  it("重名给出提示", () => {
    const rows = [newCredentialRow("stdio"), newCredentialRow("stdio")].map((row) => ({
      ...row,
      name: "TOKEN",
    }));
    render(<Harness initial={rows} transport="stdio" />);
    expect(screen.getByText("有两行的名称相同。")).toBeTruthy();
  });

  it("远程「密钥」页可选客户端证书：右栏换成选文件，名称只显示文件名", async () => {
    vi.mocked(pickFilePath)
      .mockResolvedValueOnce(`${CERT_DIR}client.pem`)
      .mockResolvedValueOnce(`${CERT_DIR}client.key`);
    const onRows = vi.fn();
    render(<Harness initial={[]} transport="http" onRows={onRows} allowClientCert />);
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const kind = screen.getByLabelText<HTMLSelectElement>("Authorization 的类型");
    expect(Array.from(kind.options).map((o) => o.textContent)).toContain("客户端证书 / 私钥文件");
    fireEvent.change(kind, { target: { value: "client_cert" } });
    expect(screen.queryByLabelText(/的密钥$/)).toBeNull();
    expect(screen.getByText("有一行客户端证书还没有选择证书文件。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "选择证书文件" }));
    await screen.findByText("已选择 client.pem，保存后生效");
    fireEvent.click(screen.getByRole("button", { name: "单独的私钥文件（可选）" }));
    await screen.findByText("已选择 client.pem + client.key，保存后生效");
    const name = screen.getByLabelText<HTMLInputElement>("凭据名称");
    expect(name.value).toBe("client.pem + client.key");
    expect(name.disabled).toBe(true);
    const last = onRows.mock.calls.at(-1)?.[0] as McpCredentialRow[];
    expect(rowsToInputs(last)).toEqual([
      {
        key: null,
        name: "",
        kind: "client_cert",
        value: null,
        certPath: `${CERT_DIR}client.pem`,
        keyPath: `${CERT_DIR}client.key`,
      },
    ]);
  });

  it("不开 allowClientCert（添加表单）时远程也没有客户端证书选项", () => {
    render(<Harness initial={[]} transport="http" />);
    fireEvent.click(screen.getByRole("button", { name: "添加项" }));
    const kind = screen.getByLabelText<HTMLSelectElement>("Authorization 的类型");
    expect(Array.from(kind.options).map((o) => o.textContent)).not.toContain(
      "客户端证书 / 私钥文件",
    );
  });
});

describe("McpCredentialMeta", () => {
  it("显示类型、来源与保存状态文案", () => {
    const { container } = render(<McpCredentialMeta kind="bearer" source="imported" set={false} />);
    expect(container.textContent).toContain("Bearer 令牌");
    expect(container.textContent).toContain("从配置导入（已移入系统钥匙串）");
    expect(container.textContent).toContain("未保存");
  });
});

describe("mcpCredentialModel", () => {
  it("assembleValue：Bearer 补前缀且不重复，其它类型原样", () => {
    expect(assembleValue("bearer", " tok ")).toBe("Bearer tok");
    expect(assembleValue("bearer", "bearer tok")).toBe("bearer tok");
    expect(assembleValue("header", " raw ")).toBe(" raw ");
  });

  it("rowKey：远程请求头用 header: 小写键，本地用规范化环境变量名", () => {
    const remote = withKind(newCredentialRow("http"), "bearer");
    expect(rowKey(remote, "http")).toBe("header:authorization");
    const local = { ...newCredentialRow("stdio"), name: "api-key" };
    expect(rowKey(local, "stdio")).toBe("API_KEY");
  });

  it("只填值不填名称是问题；rowsToInputs 保留已保存行、值为空时传 null", () => {
    const orphan = { ...newCredentialRow("stdio"), value: "v" };
    expect(credentialRowsProblem([orphan], "stdio")).toBe("mcp.credential.problem.nameMissing");
    const fresh = { ...newCredentialRow("stdio"), name: "NEW", value: "v-1" };
    expect(rowsToInputs([...SAVED, fresh, newCredentialRow("stdio")])).toEqual([
      { key: "API_TOKEN", name: "API_TOKEN", kind: "env_secret", value: null },
      { key: null, name: "NEW", kind: "env_secret", value: "v-1" },
    ]);
  });

  it("已保存的客户端证书行：只能是客户端证书；未重选时路径传 null（保留引用）", () => {
    const [saved] = rowsFromStatus([
      {
        key: "CLIENT_CERT",
        name: "client.pem",
        kind: "client_cert",
        source: "file",
        set: true,
        updatedAtMs: null,
      },
    ]);
    expect(kindOptions(saved, "http", true)).toEqual(["client_cert"]);
    expect(kindOptions(newCredentialRow("stdio"), "stdio", true)).not.toContain("client_cert");
    expect(rowsToInputs([saved])).toEqual([
      {
        key: "CLIENT_CERT",
        name: "",
        kind: "client_cert",
        value: null,
        certPath: null,
        keyPath: null,
      },
    ]);
    const replaced = withCertFiles(saved, `${CERT_DIR}bundle.pem`, "");
    expect(replaced.name).toBe("bundle.pem");
    expect(rowsToInputs([replaced])[0]).toMatchObject({
      certPath: `${CERT_DIR}bundle.pem`,
      keyPath: null,
    });
  });
});
