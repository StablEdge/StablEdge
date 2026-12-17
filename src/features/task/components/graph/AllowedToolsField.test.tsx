import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { useToolCatalogStore } from "../../../../stores/toolCatalogStore";
import { AllowedToolsField } from "./AllowedToolsField";

const OPTIONS = [
  {
    name: "terminal",
    tool: "terminal",
    effect: "terminal",
    summary: "统一终端工具。",
    baseline: null,
  },
  {
    name: "shell_execute",
    tool: "terminal",
    effect: "terminal(action='execute')",
    summary: "统一终端工具。",
    baseline: null,
  },
  {
    name: "read",
    tool: "text_file",
    effect: "text_file(action='read')",
    summary: "统一文本文件工具。",
    baseline: "read-only",
  },
];

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useToolCatalogStore.setState({
    options: OPTIONS,
    loaded: true,
    loading: false,
    error: null,
    load: vi.fn(),
  });
});

describe("AllowedToolsField", () => {
  it("列出可勾选的工具显示名，id 放在悬停提示里，勾选写回 allowedTools", async () => {
    const onChange = vi.fn();
    render(<AllowedToolsField selected={[]} profile="read-only" onChange={onChange} />);

    expect(screen.getByTitle("shell_execute")).toHaveTextContent("执行命令");
    expect(screen.queryByText("shell_execute")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("执行命令"));

    expect(onChange).toHaveBeenCalledWith(["shell_execute"]);
  });

  it("标出当前档位已经含了的工具，避免白勾一堆无效项", () => {
    render(<AllowedToolsField selected={[]} profile="workspace-write" onChange={vi.fn()} />);

    // read 属只读基线，workspace-write 已覆盖它；shell_execute 不勾就真的用不上。
    expect(screen.getByTitle("read")).toHaveTextContent("本档已含");
    expect(screen.getByTitle("shell_execute")).not.toHaveTextContent("本档已含");
  });

  it("清单外的已存名字照旧显示并标注，不静默丢掉", () => {
    render(
      <AllowedToolsField selected={["some_plugin_tool"]} profile="read-only" onChange={vi.fn()} />,
    );

    expect(screen.getByText("some_plugin_tool")).toBeInTheDocument();
    expect(screen.getByText("不在当前工具清单里")).toBeInTheDocument();
  });

  it("留了手填入口：清单只反映这一版装着的工具，不能把清单外的用法一刀切掉", async () => {
    const onChange = vi.fn();
    render(<AllowedToolsField selected={["read"]} profile="read-only" onChange={onChange} />);

    await userEvent.type(screen.getByPlaceholderText("手填清单外的工具名"), "subagent_tool{Enter}");

    expect(onChange).toHaveBeenCalledWith(["read", "subagent_tool"]);
  });

  it("清单读不到时给出重试，而不是伪装成空清单", async () => {
    const load = vi.fn();
    useToolCatalogStore.setState({ options: [], loaded: false, error: "boom", load });
    render(<AllowedToolsField selected={[]} profile="read-only" onChange={vi.fn()} />);

    // 空清单会被读成"这个任务不需要任何工具"，而白名单为空在只读档下是能跑的，
    // 于是错误被时间掩埋——所以这里必须是可见的错误 + 重试。
    expect(screen.getByText(/读不到工具清单/)).toBeInTheDocument();
    await userEvent.click(screen.getByText("重试"));
    expect(load).toHaveBeenCalledWith(true);
  });

  it("搜索缩小清单，48 条里找一个名字不该靠滚", async () => {
    render(<AllowedToolsField selected={[]} profile="read-only" onChange={vi.fn()} />);

    const search = screen.getByPlaceholderText("搜索工具");
    await userEvent.type(search, "shell");
    expect(screen.getByText("执行命令")).toBeInTheDocument();
    expect(screen.queryByText("读取文件")).not.toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, "读取");
    expect(screen.getByText("读取文件")).toBeInTheDocument();
    expect(screen.queryByText("执行命令")).not.toBeInTheDocument();
  });
});
