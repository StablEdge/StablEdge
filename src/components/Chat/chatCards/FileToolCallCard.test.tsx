/**
 * 文件工具卡的两种点击各管一件事。
 *
 * 这张卡的全部价值是"改了什么"，所以 diff 常驻、不可收起；长改动默认裁到几行，
 * 点卡片就地撑到完整高度。而 agent 写盘是静默的，编辑器只在用户主动要求时才动，
 * 于是"就地看全"和"去编辑器改"必须分开：点文件名（标签头）或 ↗ 才打开文件并定位。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_EDITOR_PANEL_HIDDEN } from "../../Layout/layoutPrefs";
import { PREF_KEY_OPEN_WITH } from "../../../features/open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../../../features/open-with/openWithPrefs";
import { FileToolCallCard } from "./FileToolCallCard";
import { FILE_CARD_LINE_LOOKUP_MAX_BYTES } from "../constants";

const openFile = vi.hoisted(() => vi.fn());
const revealRange = vi.hoisted(() => vi.fn());
const reveal = vi.hoisted(() => vi.fn());

/**
 * monaco-editor 在 jsdom 下解析不了。桩件保留真实契约里对卡片可见的那部分：按
 * `expanded` 切换渲染高度，并在内容超出裁切上限时回报 overflow。
 */
vi.mock("../../editor/MiniMonacoDiff", () => ({
  MiniMonacoDiff: ({
    modified,
    expanded,
    onOverflowChange,
  }: {
    modified: string;
    expanded?: boolean;
    onOverflowChange?: (overflow: boolean) => void;
  }) => {
    onOverflowChange?.(modified.split("\n").length > 4);
    return (
      <div data-testid="mini-diff" data-expanded={String(!!expanded)}>
        {modified}
      </div>
    );
  },
}));

vi.mock("../../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ openFile, revealRange, tabs: [] }) },
}));

vi.mock("../../../stores/fileRevealStore", () => ({
  useFileRevealStore: { getState: () => ({ reveal }) },
}));

const invokeCmd = vi.hoisted(() =>
  vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "fs_list_external_editors")
      return [{ id: "vscode", name: "VS Code", extensions: [] }];
    if (cmd === "fs_read_text_head") return { text: "line\n1\n2", truncated: false, total_size: 8 };
    return null;
  }),
);
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

const LONG_INPUT = JSON.stringify({
  path: "src/a.ts",
  old_text: "const a = 1;",
  new_text: ["1", "2", "3", "4", "5", "6"].join("\n"),
});

const SHORT_INPUT = JSON.stringify({
  path: "src/a.ts",
  old_text: "const a = 1;",
  new_text: "const a = 2;",
});

// 状态标签走 i18n（tool.status.*）；setup 不加载语言包，不初始化时 t() 原样返回 key。
beforeAll(async () => {
  await initI18n("zh-CN");
});

// 偏好全空会命中新安装预设（仅对话、编辑器隐藏），点文件名会改走临时预览窗；
// 这里验证的是「内置编辑器打开并定位」，故显式声明编辑器栏可见。
beforeEach(() => {
  useUiPreferences.setState({ values: { [PREF_KEY_EDITOR_PANEL_HIDDEN]: "0" } });
});

describe("FileToolCallCard 点击语义", () => {
  it("diff 常驻显示，点卡片在裁切与完整高度之间切换", async () => {
    const user = userEvent.setup();
    render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="ok" />);

    // 收起态也仍然看得到 diff——这张卡不支持把改动藏起来。
    expect(screen.getByTestId("mini-diff")).toHaveAttribute("data-expanded", "false");

    await user.click(screen.getByTitle("展开完整改动"));
    expect(screen.getByTestId("mini-diff")).toHaveAttribute("data-expanded", "true");
    expect(openFile).not.toHaveBeenCalled();

    await user.click(screen.getByTitle("收起为摘要"));
    expect(screen.getByTestId("mini-diff")).toHaveAttribute("data-expanded", "false");
    expect(openFile).not.toHaveBeenCalled();
  });

  it("改动没超出裁切上限时不给展开入口，避免点了没反应", () => {
    render(<FileToolCallCard toolName="file_modify" input={SHORT_INPUT} output="ok" />);

    expect(screen.getByTestId("mini-diff")).toBeInTheDocument();
    expect(screen.queryByTitle("展开完整改动")).not.toBeInTheDocument();
  });

  it("点标签头打开文件并定位，且不连带切换展开态", async () => {
    const user = userEvent.setup();
    render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="ok" />);

    await user.click(screen.getByRole("button", { name: "a.ts" }));

    expect(openFile).toHaveBeenCalledTimes(1);
    expect(revealRange).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
    // 冒泡到整卡的展开不能被触发，否则点开文件时 diff 会莫名跟着抻开。
    expect(screen.getByTestId("mini-diff")).toHaveAttribute("data-expanded", "false");
  });

  it("↗ 菜单列出外部编辑器，选中后按首个改动行打开", async () => {
    const user = userEvent.setup();
    render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="ok" />);

    await user.click(screen.getByTestId("file-card-open-menu"));
    await user.click(await screen.findByRole("button", { name: "VS Code" }));

    const openCall = invokeCmd.mock.calls.find(([cmd]) => cmd === "fs_open_in_external_editor");
    expect(openCall?.[1]).toMatchObject({ editorId: "vscode", line: 2 });
    expect(screen.getByTestId("mini-diff")).toHaveAttribute("data-expanded", "false");
  });

  it("算行号只读文件开头 1 MB，不整读", async () => {
    const user = userEvent.setup();
    invokeCmd.mockClear();
    render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="ok" />);

    await user.click(screen.getByTestId("file-card-open-menu"));
    await user.click(await screen.findByRole("button", { name: "VS Code" }));

    const headCall = invokeCmd.mock.calls.find(([cmd]) => cmd === "fs_read_text_head");
    expect(headCall?.[1]).toMatchObject({ maxBytes: FILE_CARD_LINE_LOOKUP_MAX_BYTES });
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === "fs_read_text")).toBe(false);
  });

  it("改动不在读到的开头里（大文件被截断）时从第 1 行打开", async () => {
    const user = userEvent.setup();
    invokeCmd.mockClear();
    const base = invokeCmd.getMockImplementation();
    invokeCmd.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === "fs_read_text_head"
        ? { text: "header\nunrelated", truncated: true, total_size: 1 << 30 }
        : ((await base?.(cmd, args)) ?? null),
    );
    try {
      render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="ok" />);
      await user.click(screen.getByTestId("file-card-open-menu"));
      await user.click(await screen.findByRole("button", { name: "VS Code" }));
      const openCall = invokeCmd.mock.calls.find(([cmd]) => cmd === "fs_open_in_external_editor");
      expect(openCall?.[1]).toMatchObject({ line: 1 });
    } finally {
      if (base) invokeCmd.mockImplementation(base);
    }
  });

  it("右键卡片在指针处弹出与 ↗ 相同的菜单，且不切换展开态", async () => {
    const user = userEvent.setup();
    invokeCmd.mockClear();
    render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="ok" />);

    fireEvent.contextMenu(screen.getByTestId("mini-diff"), { clientX: 40, clientY: 60 });
    expect(await screen.findByTestId("file-card-open-menu-context")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "VS Code" }));

    const openCall = invokeCmd.mock.calls.find(([cmd]) => cmd === "fs_open_in_external_editor");
    expect(openCall?.[1]).toMatchObject({ editorId: "vscode", line: 2 });
    expect(screen.getByTestId("mini-diff")).toHaveAttribute("data-expanded", "false");
  });

  it("参数未收齐或写盘失败时不接管右键", () => {
    render(
      <FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="Error: denied" failed />,
    );
    expect(fireEvent.contextMenu(screen.getByTestId("mini-diff"))).toBe(true);
    expect(screen.queryByTestId("file-card-open-menu-context")).not.toBeInTheDocument();
  });

  it("工具报告了行号时，头部显示范围，内外编辑器都按它定位", async () => {
    const user = userEvent.setup();
    invokeCmd.mockClear();
    revealRange.mockClear();
    render(
      <FileToolCallCard
        toolName="file_modify"
        input={LONG_INPUT}
        output="Modified src/a.ts (lines 40-45)"
      />,
    );

    expect(screen.getByTestId("file-card-lines")).toHaveTextContent("L40–45");
    await user.click(screen.getByRole("button", { name: "a.ts" }));
    expect(revealRange).toHaveBeenCalledWith(expect.any(String), 40, 45);

    await user.click(screen.getByTestId("file-card-open-menu"));
    await user.click(await screen.findByRole("button", { name: "VS Code" }));
    const openCall = invokeCmd.mock.calls.find(([cmd]) => cmd === "fs_open_in_external_editor");
    expect(openCall?.[1]).toMatchObject({ line: 40 });
    expect(invokeCmd.mock.calls.some(([cmd]) => String(cmd).startsWith("fs_read_text"))).toBe(
      false,
    );
  });

  it("多处修改：头部标首处行号与其余处数，diff 各段分开展示", async () => {
    const user = userEvent.setup();
    revealRange.mockClear();
    const input = JSON.stringify({
      action: "modify",
      path: "src/a.ts",
      edits: [
        { old_text: "a", new_text: "A" },
        { old_text: "b", new_text: "B" },
      ],
    });
    render(
      <FileToolCallCard
        toolName="text_file"
        input={input}
        output="Modified src/a.ts (lines 3-3, 20-22)"
      />,
    );

    expect(screen.getByTestId("file-card-lines")).toHaveTextContent("L3 +1");
    expect(screen.getByTestId("mini-diff")).toHaveTextContent("A ⋯ B");
    await user.click(screen.getByRole("button", { name: "a.ts" }));
    expect(revealRange).toHaveBeenCalledWith(expect.any(String), 3, 3);
  });

  it("点文件名按「默认打开方式」设置打开：设为外部程序时不进内置编辑器", async () => {
    const user = userEvent.setup();
    invokeCmd.mockClear();
    openFile.mockClear();
    useUiPreferences.setState({
      values: {
        [PREF_KEY_EDITOR_PANEL_HIDDEN]: "0",
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({
          ...emptyPrefs(),
          exts: { ts: "external:vscode" },
        }),
      },
    });
    render(
      <FileToolCallCard
        toolName="file_modify"
        input={LONG_INPUT}
        output="Modified src/a.ts (lines 40-45)"
      />,
    );

    await user.click(screen.getByRole("button", { name: "a.ts" }));
    const openCall = invokeCmd.mock.calls.find(([cmd]) => cmd === "fs_open_in_external_editor");
    expect(openCall?.[1]).toMatchObject({ editorId: "vscode", line: 40 });
    expect(openFile).not.toHaveBeenCalled();
  });

  it("失败的编辑不给 ↗", () => {
    render(<FileToolCallCard toolName="file_modify" input={LONG_INPUT} output="Error: nope" />);
    expect(screen.queryByTestId("file-card-open-menu")).not.toBeInTheDocument();
  });

  it("被拦下没执行的编辑显示「未执行」，按失败样式且不给 ↗", () => {
    render(
      <FileToolCallCard
        toolName="file_modify"
        input={LONG_INPUT}
        output="无人值守只读档，未执行"
        executed={false}
      />,
    );
    expect(screen.getByText("未执行")).toHaveAttribute("data-status-tone", "bad");
    expect(screen.queryByTestId("file-card-open-menu")).not.toBeInTheDocument();
  });

  it("入参还没流完时既无 diff 也无展开交互", () => {
    render(<FileToolCallCard toolName="file_modify" input='{"path":"src/a.ts"' />);

    expect(screen.queryByTestId("mini-diff")).not.toBeInTheDocument();
    expect(screen.queryByTitle("展开完整改动")).not.toBeInTheDocument();
  });
});
