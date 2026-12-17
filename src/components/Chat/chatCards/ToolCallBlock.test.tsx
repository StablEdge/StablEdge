import { fireEvent, render, screen } from "@testing-library/react";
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
    "tool.skill.use": "使用",
    "tool.skillInstall.preview": "预览安装",
    "tool.skillInstall.commit": "安装",
  };
  return { useTranslation: () => ({ t: (key: string) => labels[key] ?? key }) };
});

import { ToolCallBlock } from "./ToolCallBlock";

describe("ToolCallBlock", () => {
  it("写文件参数还在接收时显示流光动词和不渐变的文件名，不出工具框", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "text_file",
            input: '{"action":"modify","path":"src/app/main.ts","edits":[{"old_text":"a',
          },
        ]}
      />,
    );

    expect(screen.getByText("status.editingFile").className).toContain("sd-shimmer-text");
    expect(screen.getByText("main.ts").className).not.toContain("sd-shimmer-text");
    expect(screen.queryByTestId("file-tool-call-card")).toBeNull();
  });

  it("写文件参数收齐后交给文件卡片", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "text_file",
            input: '{"action":"create","path":"a.ts","content":"x"}',
          },
        ]}
      />,
    );

    expect(screen.getByTestId("file-tool-call-card")).toBeTruthy();
    expect(screen.queryByText("status.creatingFile")).toBeNull();
  });

  it("shows action_name instead of the raw tool name", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "shell_execute",
            input: '{"action_name":"上传空白PPT","command":"python a.py"}',
            output: "done",
          },
        ]}
      />,
    );
    expect(screen.getByText("上传空白PPT")).toBeInTheDocument();
    expect(screen.queryByText("shell")).not.toBeInTheDocument();
  });

  it("resolves action_name from streaming partial JSON (real-time)", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "shell_execute",
            input: '{"action_name":"运行脚本","command":"python ',
          },
        ]}
      />,
    );
    expect(screen.getByText("运行脚本")).toBeInTheDocument();
  });

  it("file_create 参数流式中显示正在创建与文件名", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "file_create",
            input: '{"path":"src/a.ts","content":"export ',
          },
        ]}
      />,
    );
    expect(screen.getByText("status.creatingFile")).toBeTruthy();
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(screen.queryByTestId("file-tool-call-card")).toBeNull();
  });

  it("renders consolidated text_file write actions as file edit cards", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "text_file",
            input: '{"action":"modify","path":"src/a.ts","old_text":"a","new_text":"b"}',
          },
        ]}
      />,
    );
    expect(screen.getByTestId("file-tool-call-card")).toHaveAttribute("data-tool", "text_file");
  });

  it("renders a failure tag (not a running one) for cancelled/denied calls", () => {
    const { container } = render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "office_pptx",
            input: '{"action_name":"创建空白PPT","action":"create_blank"}',
            failed: true,
          },
        ]}
      />,
    );
    expect(screen.getByText("创建空白PPT")).toBeInTheDocument();
    expect(container.querySelector('[data-status-tone="run"]')).toBeNull();
    expect(container.querySelector('[data-status-tone="bad"]')).not.toBeNull();
  });

  it("keeps grep as a compact non-expandable card", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "grep",
            input: '{"pattern":"foo"}',
            output: "matched",
          },
        ]}
      />,
    );
    expect(screen.getByText("搜索文件")).toBeInTheDocument();
    expect(screen.queryByText("grep")).not.toBeInTheDocument();
    expect(screen.queryByText(/输入：/)).not.toBeInTheDocument();
    expect(screen.queryByText(/输出：/)).not.toBeInTheDocument();
  });

  it("keeps consolidated text_file search as a compact card", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "text_file",
            input: '{"action":"search","pattern":"foo"}',
            output: "matched",
          },
        ]}
      />,
    );
    expect(screen.getByText("搜索文件")).toBeInTheDocument();
    expect(screen.queryByText(/输入：/)).not.toBeInTheDocument();
  });

  it("folds consecutive non-authoring skill actions into one sanitized Skill group", () => {
    const actions = [
      ["list", "浏览目录"],
      ["search", "查找"],
      ["load", "加载 · pptx"],
      ["list_files", "查看文件 · pptx"],
      ["read_file", "勘读文件 · pptx"],
      ["read_section", "勘读章节 · pptx"],
      ["copy_file", "复制资源 · pptx"],
    ] as const;
    const { container } = render(
      <ToolCallBlock
        calls={actions.map(([action], index) => ({
          toolCallId: `skill-${index}`,
          toolName: "skill",
          input: JSON.stringify({
            action_name: `不可见动作${index}`,
            action,
            skill_name: action === "list" || action === "search" ? undefined : "pptx",
            query: "不可见查询",
            path: "不可见/reference.md",
            args: "不可见 prompt",
          }),
          output: "## Skill: pptx\n不可见 SKILL.md 正文与原始 output",
        }))}
      />,
    );

    expect(screen.getAllByTestId("collapsible-tool-call-group")).toHaveLength(1);
    expect(container.querySelector(".lucide-sparkles")).not.toBeNull();
    fireEvent.click(screen.getByText("Skill"));
    expect(screen.getAllByText("Skill")).toHaveLength(1);
    actions.forEach(([, detail]) => expect(screen.getByText(detail)).toBeInTheDocument());
    expect(container.querySelectorAll("[data-testid='compact-tool-call-card']")).toHaveLength(
      actions.length,
    );
    expect(screen.queryByText(/不可见/)).not.toBeInTheDocument();
  });

  it("keeps skill summaries stable for historical and streaming partial args", () => {
    const { container } = render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "historical-skill",
            toolName: "skill",
            input: '{"action_name":"旧版加载","skill_name":"pdf"}',
            output: "SECRET_SKILL_BODY",
          },
          {
            toolCallId: "streaming-skill",
            toolName: "skill",
            input:
              '{"action_name":"加载技能","action":"load","skill_name":"pptx","args":"unfinished',
          },
          {
            toolCallId: "early-streaming-skill",
            toolName: "skill",
            input: '{"action_name":"正在选择',
          },
          {
            toolCallId: "failed-skill",
            toolName: "skill",
            input: '{"action":"read_section","skill_name":"broken"}',
            output: "Error: section not found",
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByText("Skill"));
    expect(screen.getByText("加载 · pdf")).toBeInTheDocument();
    expect(screen.getByText("加载 · pptx")).toBeInTheDocument();
    expect(screen.getByText("使用")).toBeInTheDocument();
    expect(screen.getByText("勘读章节 · broken")).toBeInTheDocument();
    expect(screen.queryByText("SECRET_SKILL_BODY")).not.toBeInTheDocument();
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(2);
    expect(container.querySelectorAll(".lucide-x")).toHaveLength(1);
    expect(screen.getAllByTestId("collapsible-tool-call-group")).toHaveLength(1);
  });

  it("renders skill installation without tokens, source, candidates, or raw output", () => {
    const { container } = render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "install-preview",
            toolName: "skill_install",
            input:
              '{"action_name":"预览","action":"preview","source":{"type":"https_archive","url":"SECRET_URL"}}',
            output: '{"preview_token":"SECRET_TOKEN","candidates":[{"name":"SECRET_CANDIDATE"}]}',
          },
          {
            toolCallId: "install-commit",
            toolName: "skill_install",
            input:
              '{"action":"commit","preview_token":"SECRET_TOKEN","candidate_id":"SECRET_CANDIDATE"}',
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByText("Skill"));
    expect(screen.getByText("预览安装")).toBeInTheDocument();
    expect(screen.getByText("安装")).toBeInTheDocument();
    expect(screen.queryByText(/SECRET_/)).not.toBeInTheDocument();
    expect(container.querySelectorAll("[data-testid='compact-tool-call-card']")).toHaveLength(2);
    expect(container.querySelectorAll(".lucide-package-plus")).toHaveLength(2);
  });

  it("keeps Skill authoring file tools reviewable instead of sanitizing them", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "create-skill",
            toolName: "file_create",
            input:
              '{"path":"skills/user/demo/SKILL.md","content":"REVIEWABLE_SKILL_AUTHORING_CONTENT"}',
          },
          {
            toolCallId: "modify-skill",
            toolName: "file_modify",
            input:
              '{"path":"skills/user/demo/SKILL.md","old_text":"old","new_text":"REVIEWABLE_SKILL_EDIT"}',
          },
        ]}
      />,
    );

    expect(screen.getAllByTestId("file-tool-call-card")).toHaveLength(2);
    expect(screen.getByText(/REVIEWABLE_SKILL_AUTHORING_CONTENT/)).toBeInTheDocument();
    expect(screen.getByText(/REVIEWABLE_SKILL_EDIT/)).toBeInTheDocument();
    expect(screen.queryByTestId("compact-tool-call-card")).not.toBeInTheDocument();
  });
});
