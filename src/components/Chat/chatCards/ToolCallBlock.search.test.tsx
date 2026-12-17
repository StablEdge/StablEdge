/**
 * 「搜索文件」紧凑行（任务二十九）：搜索词 · 相对范围、悬停全路径、单文件可点开 / 目录不可点、
 * 行尾命中数、长 detail 不把标签挤成竖排、读搜交替合进同一个「勘阅」组。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./FileToolCallCard", () => ({ FileToolCallCard: () => null }));

vi.mock("react-i18next", async () => {
  const common = (await import("../../../i18n/locales/zh-CN/common.json")).default;
  const chat = (await import("../../../i18n/locales/zh-CN/chat.json")).default;
  const labels: Record<string, string> = { ...chat, ...common };
  const t = (key: string, vars?: Record<string, unknown>) =>
    (labels[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars?.[name]));
  return { useTranslation: () => ({ t }) };
});

vi.mock("../../../i18n/t", async () => {
  const chat = (await import("../../../i18n/locales/zh-CN/chat.json")).default as Record<
    string,
    string
  >;
  return { tChat: (key: string) => chat[key] ?? key, tNs: (_: string, key: string) => key };
});

const openWith = vi.hoisted(() => vi.fn(() => Promise.resolve({ kind: "app" })));
vi.mock("../../../features/open-with/openWith", () => ({ openWith }));

import { ToolCallBlock } from "./ToolCallBlock";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const ROOT = "C:\\Users\\me\\repo";
const OUTSIDE = "C:\\Users\\me\\other\\src\\tools\\definitions.ts";

function setWorkspaceRoot(path: string) {
  useWorkspaceStore.setState({
    state: { active_workspace: { path } } as never,
  });
}

const search = (id: string, input: object, output?: string) => ({
  toolCallId: id,
  toolName: "text_file",
  input: JSON.stringify({ action: "search", ...input }),
  output,
});
const read = (id: string, path: string) => ({
  toolCallId: id,
  toolName: "text_file",
  input: JSON.stringify({ action: "read", path }),
  output: "1|x",
});

describe("ToolCallBlock 搜索文件紧凑行", () => {
  beforeEach(() => {
    openWith.mockClear();
    setWorkspaceRoot(ROOT);
  });

  it("显示搜索词与最后两级路径，悬停给完整路径；单文件带文件图标并可点开", async () => {
    const user = userEvent.setup();
    render(<ToolCallBlock calls={[search("s1", { query: "TOOL_DEFS", path: OUTSIDE }, "ok")]} />);
    const row = screen.getByTestId("compact-tool-call-card");
    expect(within(row).getByText("搜索文件")).toBeInTheDocument();
    expect(screen.getByTestId("compact-tool-call-detail")).toHaveTextContent(
      "TOOL_DEFS · tools/definitions.ts",
    );
    expect(row).toHaveAttribute("title", `TOOL_DEFS · ${OUTSIDE}`);
    expect(within(row).getByTestId("link-icon-badge")).toBeInTheDocument();
    expect(row).toBeEnabled();
    await user.click(row);
    expect(openWith).toHaveBeenCalledWith(
      expect.objectContaining({ path: OUTSIDE, source: "toolCard" }),
    );
  });

  it("搜目录：相对工作区路径 + 文件夹图标，不可点", () => {
    render(
      <ToolCallBlock
        calls={[search("s1", { query: "foo", path: `${ROOT}\\src\\tools`, glob: "*.ts" }, "x")]}
      />,
    );
    const row = screen.getByTestId("compact-tool-call-card");
    expect(screen.getByTestId("compact-tool-call-detail")).toHaveTextContent(
      "foo · src/tools · *.ts",
    );
    expect(within(row).getByTestId("link-icon-badge")).toBeInTheDocument();
    expect(row).toBeDisabled();
  });

  it("mode=files 标「仅文件名」，并显示文件数", () => {
    render(
      <ToolCallBlock
        calls={[search("s1", { query: "foo", mode: "files" }, "src/foo.ts\nsrc/foo.test.ts")]}
      />,
    );
    expect(screen.getByTestId("compact-tool-call-detail")).toHaveTextContent("foo · 仅文件名");
    expect(screen.getByTestId("compact-tool-call-meta")).toHaveTextContent("2 个文件");
  });

  it("行尾显示命中数；解析不到就不显示", () => {
    const output = `${ROOT}\\a.ts:1:foo\n${ROOT}\\a.ts:5:foo\n${ROOT}\\b.ts:2:foo`;
    const { unmount } = render(<ToolCallBlock calls={[search("s1", { query: "foo" }, output)]} />);
    expect(screen.getByTestId("compact-tool-call-meta")).toHaveTextContent("3 处 / 2 个文件");
    unmount();
    render(<ToolCallBlock calls={[search("s2", { query: "foo" }, "No matches found.")]} />);
    expect(screen.queryByTestId("compact-tool-call-meta")).not.toBeInTheDocument();
  });

  it("长 detail：标签与状态不收缩不换行，detail 截断（布局快照）", () => {
    const longPath = `${OUTSIDE.replace("definitions.ts", "")}${"very_long_segment_".repeat(12)}.ts`;
    render(
      <ToolCallBlock calls={[search("s1", { query: "x".repeat(80), path: longPath }, "ok")]} />,
    );
    const row = screen.getByTestId("compact-tool-call-card");
    const classes = [...row.querySelectorAll("span")]
      .filter((span) => span.parentElement === row)
      .map((span) => span.className);
    expect({ row: row.className, children: classes }).toMatchSnapshot();
    const label = within(row).getByText("搜索文件");
    expect(label.className).toContain("shrink-0");
    expect(label.className).toContain("whitespace-nowrap");
    const detail = screen.getByTestId("compact-tool-call-detail");
    expect(detail.className).toContain("min-w-0");
    expect(detail.className).toContain("truncate");
  });

  it("读、搜交替合并进同一个「勘阅」组，标题计数正确", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCallBlock
        calls={[
          read("r1", "src/a.ts"),
          search("s1", { query: "foo" }, "ok"),
          read("r2", "src/b.ts"),
          search("s2", { query: "bar" }, "ok"),
          read("r3", "src/a.ts"),
        ]}
      />,
    );
    const groups = container.querySelectorAll("[data-testid='collapsible-tool-call-group']");
    expect(groups).toHaveLength(1);
    // a.ts 读了两次，按去重后的文件数算 2 个。
    const title = "勘阅 · 读取 2 个文件 · 搜索 2 次";
    expect(screen.getByText(title)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: title }));
    expect(screen.getAllByTestId("compact-tool-call-card")).toHaveLength(5);
    // 混合组每行保留眼睛 / 放大镜图标区分读与搜。
    expect(container.querySelectorAll(".anticon-eye")).toHaveLength(3);
    expect(container.querySelectorAll(".lucide-search")).toHaveLength(2);
  });
});
