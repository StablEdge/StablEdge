import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import { readOpenWithPrefs } from "../../../open-with/openWithPrefs";
import { resolveOpenAction } from "../../../open-with/resolveOpenAction";

const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string) =>
    cmd === "fs_list_external_editors"
      ? [
          { id: "vscode", name: "VS Code", extensions: [] },
          { id: "word", name: "Word", extensions: ["docx"] },
        ]
      : undefined,
  ),
);
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));

import { OpenWithTab } from "./OpenWithTab";

function resolveDocx() {
  return resolveOpenAction(
    { path: "D:/a.docx", source: "chatPath" },
    { prefs: readOpenWithPrefs(), editorVisible: true },
  );
}

async function pick(user: ReturnType<typeof userEvent.setup>, trigger: string, option: string) {
  await user.click(screen.getByRole("button", { name: trigger }));
  await user.click(await screen.findByRole("option", { name: option }));
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useUiPreferences.setState({ values: {} });
});

describe("OpenWithTab", () => {
  it("lists one row per category with its current choice", async () => {
    render(<OpenWithTab />);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_LIST_EXTERNAL_EDITORS));
    const office = screen.getByRole("button", { name: "Office 文档（docx / xlsx / pptx）" });
    expect(office).toHaveTextContent("应用内打开");
    expect(screen.getByRole("button", { name: "可执行文件" })).toHaveTextContent("在文件夹中显示");
    expect(screen.getByRole("button", { name: "全部恢复默认" })).toBeDisabled();
  });

  it("takes effect immediately when a category changes", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    expect(resolveDocx()).toEqual({ kind: "app" });

    await pick(user, "Office 文档（docx / xlsx / pptx）", "Word");
    expect(readOpenWithPrefs().categories).toEqual({ office: "external:word" });
    expect(resolveDocx()).toEqual({ kind: "external", editorId: "word" });
  });

  it("expands a category into per-extension rules that default to the category", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    await user.click(
      screen.getByRole("button", { name: "展开「Office 文档（docx / xlsx / pptx）」的扩展名细则" }),
    );
    const region = screen.getByRole("region");
    expect(within(region).getByRole("button", { name: ".docx" })).toHaveTextContent(
      "跟随大类（应用内打开）",
    );

    await pick(user, ".docx", "系统默认程序");
    expect(readOpenWithPrefs().exts).toEqual({ docx: "system" });
    expect(resolveDocx()).toEqual({ kind: "system" });
    expect(screen.getByText("1 条细则覆盖")).toBeInTheDocument();

    await pick(user, ".docx", "跟随大类（应用内打开）");
    expect(readOpenWithPrefs().exts).toEqual({});
    expect(screen.queryByText("1 条细则覆盖")).not.toBeInTheDocument();
  });

  it("does not offer the system app for scripts", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    await user.type(screen.getByRole("searchbox"), "ps1");
    await user.click(screen.getByRole("button", { name: ".ps1" }));
    const names = screen.getAllByRole("option").map((option) => option.textContent);
    expect(names).not.toContain("系统默认程序");
    expect(names).toContain("在文件夹中显示");
  });

  it("filters by extension and reports no match", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    await user.type(screen.getByRole("searchbox"), ".pdf");
    expect(screen.getByRole("button", { name: "PDF" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "图片" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: ".pdf" })).toBeInTheDocument();

    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "nothing-here");
    expect(screen.getByText("没有匹配「nothing-here」的扩展名")).toBeInTheDocument();
  });

  it("X3: restoring every default asks first; cancel keeps the choice", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    await pick(user, "PDF", "系统默认程序");
    await user.click(screen.getByRole("button", { name: "全部恢复默认" }));
    expect(screen.getByText("所有文件类型都恢复默认打开方式？")).toBeInTheDocument();
    expect(screen.getByText("你单独设置过的 1 条打开方式会被覆盖。")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "取消" }).at(-1)!);
    expect(readOpenWithPrefs().categories).toEqual({ pdf: "system" });
    expect(screen.queryByText("所有文件类型都恢复默认打开方式？")).not.toBeInTheDocument();
  });

  it("restores every default after confirming", async () => {
    const user = userEvent.setup();
    render(<OpenWithTab />);
    await pick(user, "PDF", "系统默认程序");
    await user.click(screen.getByRole("button", { name: "全部恢复默认" }));
    await user.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(readOpenWithPrefs().categories).toEqual({});
    expect(screen.getByText("已恢复默认打开方式")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "PDF" })).toHaveTextContent("应用内打开");
  });
});
