import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

// FileToolCallCard 间接依赖 monaco-editor，在 jsdom 下无法解析；这里用轻量桩
// 覆盖 ToolCallBlock 的分流逻辑。
vi.mock("./FileToolCallCard", () => ({
  FileToolCallCard: (props: { toolName: string; input: string }) => (
    <div data-testid="file-tool-call-card" data-tool={props.toolName}>
      {props.input}
    </div>
  ),
}));

vi.mock("react-i18next", async () => {
  const common = (await import("../../../i18n/locales/zh-CN/common.json")).default;
  const labels: Record<string, string> = {
    ...common,
    "tool.readGroup": "勘阅",
    "tool.genericAction": "执行工具",
    "tool.webResearchGroup": "联网调研",
    "tool.unknownFile": "未知文件",
    "tool.remoteSendFile": "发送文件到聊天",
    "tool.pluginWorkspace.list": "查看插件工作区",
    "tool.pluginWorkspace.getContext": "读取插件上下文",
    "tool.pluginWorkspace.open": "打开插件工作区",
    "tool.pluginWorkspace.invokeAction": "执行插件操作",
    "tool.pluginWorkspace.attachFile": "向插件添加文件",
    "tool.pluginWorkspace.attachImage": "向插件添加图片",
    "tool.pluginWorkspace.close": "关闭插件工作区",
    "tool.pluginWorkspace.fallback": "操作插件工作区",
    "tool.pluginWorker": "调用插件 Worker",
    "tool.skill.list": "浏览目录",
    "tool.skill.search": "查找",
    "tool.skill.load": "加载",
    "tool.skill.listFiles": "查看文件",
    "tool.skill.readFile": "勘读文件",
    "tool.skill.readSection": "勘读章节",
    "tool.skill.copyFile": "复制资源",
    "tool.skill.runScript": "运行脚本",
    "tool.skill.use": "使用",
    "tool.skillInstall.preview": "预览安装",
    "tool.skillInstall.commit": "安装",
  };
  return { useTranslation: () => ({ t: (key: string) => labels[key] ?? key }) };
});

import { ToolCallBlock } from "./ToolCallBlock";

describe("ToolCallBlock standard tools", () => {
  it("does not change ordinary read and grep rendering", () => {
    // 相邻的读、搜会合进「勘阅」组（见 ToolCallBlock.search.test.tsx），这里分开渲染看单行。
    const { container } = render(
      <ToolCallBlock
        calls={[
          { toolCallId: "read", toolName: "read", input: '{"path":"src/plain.ts"}', output: "1|x" },
        ]}
      />,
    );
    expect(screen.getByText("读取文件")).toBeInTheDocument();
    expect(screen.getByText("plain.ts L1-1")).toBeInTheDocument();
    expect(container.querySelector(".anticon-eye")).not.toBeNull();

    render(
      <ToolCallBlock
        calls={[
          { toolCallId: "grep", toolName: "grep", input: '{"pattern":"needle"}', output: "match" },
        ]}
      />,
    );
    expect(screen.getByText("搜索文件")).toBeInTheDocument();
    expect(screen.getByText("needle")).toBeInTheDocument();
  });

  it("shows unnamed public tool calls with a sanitized fallback label", () => {
    const { container } = render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "shell_execute",
            input: '{"command":"python a.py"}',
            output: "done",
          },
        ]}
      />,
    );
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByText("执行命令")).toBeInTheDocument();
    expect(screen.queryByText("shell")).not.toBeInTheDocument();
  });

  it("renders every visual tool without requiring action_name", () => {
    render(
      <ToolCallBlock
        calls={[
          { toolCallId: "image", toolName: "analyze_image", input: '{"path":"one.png"}' },
          {
            toolCallId: "images",
            toolName: "analyze_images",
            input: '{"paths":["one.png","two.png"]}',
          },
          { toolCallId: "pdf", toolName: "pdf_read", input: '{"path":"report.pdf"}' },
          { toolCallId: "screen", toolName: "take_screenshot", input: '{"monitor":0}' },
          {
            toolCallId: "browser-screen",
            toolName: "browser",
            input: '{"action":"screenshot"}',
          },
        ]}
      />,
    );

    expect(screen.getByText("分析图片")).toBeInTheDocument();
    expect(screen.getByText("分析多张图片")).toBeInTheDocument();
    expect(screen.getByText("阅读 PDF")).toBeInTheDocument();
    expect(screen.getByText("截取屏幕")).toBeInTheDocument();
    expect(screen.getByText("截取网页")).toBeInTheDocument();
  });

  it("keeps run_script input and structured result expandable", async () => {
    const user = userEvent.setup();
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "skill-script",
            toolName: "skill",
            input: '{"action":"run_script","skill_name":"demo","path":"scripts/run.py"}',
            output:
              "status=completed\nexit_code=0\nduration_ms=12\ntruncated=false\nstdout:\nok\nstderr:\n",
          },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Skill · 运行脚本 · demo/ }));
    expect(screen.getByText(/exit_code=0/)).toBeInTheDocument();
    expect(screen.getByText(/scripts\/run\.py/)).toBeInTheDocument();
  });

  it("covers merged public actions that do not carry action_name", () => {
    render(
      <ToolCallBlock
        calls={[
          { toolCallId: "terminal-read", toolName: "terminal", input: '{"action":"read"}' },
          { toolCallId: "terminal-wait", toolName: "terminal", input: '{"action":"wait"}' },
          { toolCallId: "browser-text", toolName: "browser", input: '{"action":"text"}' },
          { toolCallId: "proposal", toolName: "rule_proposal", input: '{"action":"propose"}' },
          { toolCallId: "revert", toolName: "rule_proposal", input: '{"action":"revert"}' },
        ]}
      />,
    );

    expect(screen.getByText("读取终端")).toBeInTheDocument();
    expect(screen.getByText("等待终端")).toBeInTheDocument();
    expect(screen.getByText("读取网页内容")).toBeInTheDocument();
    expect(screen.getByText("提交规则提案")).toBeInTheDocument();
    expect(screen.getByText("回滚规则提案")).toBeInTheDocument();
  });

  it("still shows the retired remote tools recorded by older versions", async () => {
    // `remote_send_file` 这类工具已经下线，但 0.3.9 期间调用过它们的渠道对话还在库里，入参
    // 是 {path, caption}、没有 action_name。展示名表删掉的话整张卡片会被隐藏，回看那一轮就
    // 看不出 agent 试过发文件、更看不到它失败了——历史记录不该因为工具下线而消失。
    const user = userEvent.setup();
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "remote_send_file",
            input: '{"path":"C:\\\\out\\\\report.csv","caption":"报表"}',
            output: "Error: 文件没有发到对方那里",
          },
        ]}
      />,
    );
    const label = screen.getByText("发送文件到聊天");
    expect(label).toBeInTheDocument();
    // 失败原因必须能翻出来，否则用户只知道"做过一次"而不知道结果。
    await user.click(label);
    expect(screen.getByText(/文件没有发到对方那里/)).toBeInTheDocument();
  });

  it("renders every plugin workspace action with a stable dedicated label", () => {
    const actions = [
      ["list", "查看插件工作区"],
      ["get_context", "读取插件上下文"],
      ["open", "打开插件工作区"],
      ["invoke_action", "执行插件操作"],
      ["attach_file", "向插件添加文件"],
      ["attach_image", "向插件添加图片"],
      ["close", "关闭插件工作区"],
    ] as const;
    render(
      <ToolCallBlock
        calls={actions.map(([action], index) => ({
          toolCallId: `plugin-${index}`,
          toolName: "plugin_workspace",
          input: JSON.stringify({ action, action_name: "不应成为标题" }),
          output: "ok",
        }))}
      />,
    );
    actions.forEach(([, label]) => expect(screen.getByText(label)).toBeInTheDocument());
    expect(screen.queryByText("不应成为标题")).not.toBeInTheDocument();
  });

  it("shows plugin tools running/success/failure and expandable details", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "worker-running",
            toolName: "plugin_worker",
            input: '{"worker_id":"ocr","method":"scan","params":{"page":1}}',
          },
          {
            toolCallId: "worker-success",
            toolName: "plugin_worker",
            input: '{"worker_id":"indexer","method":"build","params":{}}',
            output: '{"ok":true}',
          },
          {
            toolCallId: "workspace-failed",
            toolName: "plugin_workspace",
            input: '{"action":"open","plugin_id":"example.plugin"}',
            output: "Error: plugin unavailable",
          },
        ]}
      />,
    );

    expect(container.querySelectorAll('[data-status-tone="run"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-status-tone="ok"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-status-tone="bad"]')).toHaveLength(1);
    // 入参 JSON 与结构化成功结果都是写给模型的，不展示；运行中 / 成功的卡没有可展开的正文。
    await user.click(screen.getByText("调用插件 Worker · ocr.scan"));
    expect(screen.queryByText(/"page":1/)).not.toBeInTheDocument();
    await user.click(screen.getByText("调用插件 Worker · indexer.build"));
    expect(screen.queryByText(/"ok":true/)).not.toBeInTheDocument();
    await user.click(screen.getByText("打开插件工作区"));
    expect(screen.getByText(/plugin unavailable/)).toBeInTheDocument();
  });

  it("hides model-facing JSON and hints on generic tool cards", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "reply",
            toolName: "rule_proposal",
            input: '{"action":"propose"}',
            output:
              '{"ok": true, "action": "reply", "worker_id": "toolu_1", "outcome": "answered"}',
          },
          {
            toolCallId: "structured-error",
            toolName: "cicd",
            input: '{"action":"rerun"}',
            output: '{"error": {"code": "not_running", "message": "运行已结束"}}',
          },
          {
            toolCallId: "arg-error",
            toolName: "secret_env",
            input: '{"action":"request"}',
            output:
              "Error running secret_env: 参数无效：缺少参数 names。请按工具参数定义改正后再调用；原样重试会得到同样的错误。",
          },
        ]}
      />,
    );

    expect(container.querySelectorAll('[data-status-tone="bad"]')).toHaveLength(2);
    for (const button of screen.getAllByRole("button")) {
      if (!(button as HTMLButtonElement).disabled) await user.click(button);
    }
    expect(screen.queryByText(/"outcome"/)).not.toBeInTheDocument();
    expect(screen.getByText("运行已结束")).toBeInTheDocument();
    expect(screen.queryByText(/not_running/)).not.toBeInTheDocument();
    expect(screen.getByText("参数无效：缺少参数 names。")).toBeInTheDocument();
    expect(screen.queryByText(/原样重试/)).not.toBeInTheDocument();
  });

  it("keeps other tools expandable with command and raw output details", async () => {
    const user = userEvent.setup();
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "shell_execute",
            input: '{"action_name":"运行脚本","command":"python a.py"}',
            output: "done",
          },
        ]}
      />,
    );
    await user.click(screen.getByRole("button"));
    expect(screen.getByTestId("terminal-command")).toHaveTextContent("$ python a.py");
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.queryByText(/输入：/)).not.toBeInTheDocument();
    expect(screen.queryByText(/输出：/)).not.toBeInTheDocument();
    expect(screen.queryByText(/action_name/)).not.toBeInTheDocument();
  });

  it("renders read as a subtle horizontal row with EyeOutlined", () => {
    const { container } = render(
      <ToolCallBlock
        calls={[{ toolCallId: "c1", toolName: "read", input: '{"path":"a/b.py"}', output: "x" }]}
      />,
    );
    expect(screen.getByText("读取文件")).toBeInTheDocument();
    expect(screen.getByText("b.py L1-1")).toBeInTheDocument();
    expect(container.querySelector(".anticon-eye")).not.toBeNull();
    const compact = container.querySelector("[data-testid='compact-tool-call-card']");
    expect(compact).toHaveClass("flex");
    expect(compact).not.toHaveClass("flex-col");
  });
});
