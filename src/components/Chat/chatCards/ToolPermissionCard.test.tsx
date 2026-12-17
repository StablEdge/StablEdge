import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { ToolPermissionCard } from "./ToolPermissionCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("ToolPermissionCard decided state", () => {
  it("批准后不再整卡消失，原位留一行结局（S4，细节见 outcome.test）", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "运行脚本", command: "python a.py" }}
        status="approved"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByTestId("tool-permission-outcome")).toHaveTextContent("已允许");
  });

  it("shows an explicit rejected state once denied", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="office_pptx"
        toolInput={{ action_name: "创建PPT", action: "create_blank" }}
        status="denied"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("已拒绝")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许" })).not.toBeInTheDocument();
  });

  // 失效必须自己说话，静默收起会让用户以为放行已经生效。
  it("失效时不能静默收起，要说明决定没送达", () => {
    const { container } = render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "运行脚本", command: "python a.py" }}
        status="expired"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("确认已失效")).toBeInTheDocument();
    expect(screen.getByText(/工具也没有执行/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许" })).not.toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass("rounded-chat-block", "bg-chat-block");
    expect(container.querySelector('[data-status-tone="off"]')).toBeTruthy();
    expect(container.innerHTML).not.toContain("bg-surface-2");
  });
});

describe("ToolPermissionCard", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("pending 对齐普通工具卡并使用中性按钮层级", () => {
    const { container } = render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "运行脚本", command: "python a.py" }}
        status="pending"
        turnWideAllowed
        onApprove={vi.fn()}
      />,
    );
    expect(container.firstElementChild).toHaveClass("rounded-chat-block", "bg-chat-block");
    // 等待中卡头不挂「待确认」（12-01），状态只在卡片属性上。
    expect(container.querySelector('[data-status-tone="wait"]')).toBeNull();
    expect(container.querySelector('[data-decision-status="waiting"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "允许本次" })).toHaveClass(
      "bg-brand",
      "text-on-accent",
    );
    expect(screen.getByRole("button", { name: "本轮都允许执行命令" })).toHaveClass(
      "bg-chat-inset",
      "text-fg-secondary",
    );
    expect(container.innerHTML).not.toMatch(/\bborder-line\b/);
    expect(screen.getByRole("button", { name: "拒绝" })).toHaveClass("text-fg-muted");
    expect(container.innerHTML).not.toMatch(/blue-|zinc-|gray-|dark:/);
  });

  it("shows skill confirmation copy", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="skill"
        toolInput={{ action_name: "加载PPT技能", action: "load", skill_name: "pptx" }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("Skill 使用确认")).toBeInTheDocument();
    expect(screen.getByText("加载PPT技能")).toBeInTheDocument();
  });

  it("shows kind, scope and title of a memory write instead of raw params", () => {
    render(
      <ToolPermissionCard
        approvalId="a-memory"
        toolName="memory"
        approvalScope="single_call"
        toolInput={{
          action: "append",
          action_name: "新增长期记忆",
          scope: "project",
          kind: "experience",
          title: "发布流程",
          tags: ["release", "git"],
          text_chars: 12,
          summary: "先打 tag 再推送",
          summary_truncated: false,
        }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText(/经验记忆/)).toBeInTheDocument();
    expect(screen.getByText("当前项目")).toBeInTheDocument();
    // 卡头「修改记忆 · 记忆标题」（12-01：摘要取结构化字段，不再取 action_name），正文照旧写标题。
    const header = screen.getByTestId("decision-card-header");
    expect(header).toHaveTextContent("修改记忆");
    expect(header).toHaveTextContent("发布流程");
    expect(header).not.toHaveTextContent("新增长期记忆");
    expect(screen.getAllByText("发布流程")).toHaveLength(2);
    expect(screen.getByText(/内容（12 字）/)).toBeInTheDocument();
    expect(screen.getByText("#release #git")).toBeInTheDocument();
    expect(screen.queryByText("查看参数")).not.toBeInTheDocument();
    expect(screen.queryByTestId("memory-approval-usage")).not.toBeInTheDocument();
  });

  it("shows the kind change and scope budget when promoting to deep memory", () => {
    render(
      <ToolPermissionCard
        approvalId="a-promote"
        toolName="memory"
        approvalScope="single_call"
        toolInput={{
          action: "update",
          action_name: "修正长期记忆",
          scope: "user",
          memory_id: "mem-1",
          kind: "deep",
          title: "",
          current_kind: "experience",
          current_title: "语言偏好",
          tags: [],
          text_chars: 7,
          summary: "回复用简体中文",
          summary_truncated: false,
          deep_usage: { entries: 12, chars: 980 },
        }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText(/经验记忆.*→.*深刻记忆/)).toBeInTheDocument();
    // 标题没改：只在卡头写一次是哪条记忆，正文不再列。
    expect(screen.getAllByText("语言偏好")).toHaveLength(1);
    expect(screen.getByTestId("decision-card-header")).toHaveTextContent("语言偏好");
    expect(screen.getByTestId("memory-approval-usage")).toHaveTextContent(
      "该范围深刻记忆已用 12 / 20 条，980 / 1,500 字",
    );
  });

  it("shows structured run_script fields and single-call actions", () => {
    render(
      <ToolPermissionCard
        approvalId="a-script"
        toolName="skill"
        approvalScope="single_call"
        turnWideAllowed
        toolInput={{
          action_name: "运行解析脚本",
          action: "run_script",
          skill_name: "pdf",
          path: "scripts/extract.mts",
          argv: ["input file.pdf"],
          timeout_seconds: 90,
          network_hosts: ["api.example.com"],
        }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("scripts/extract.mts")).toBeInTheDocument();
    expect(screen.getByText(/运行时.*TypeScript \(tsx\)/)).toBeInTheDocument();
    expect(screen.getByText(/网络.*任意端口）\+ 本机服务.*api\.example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/脚本可以连本机服务.*Redis、Docker/)).toBeInTheDocument();
    expect(screen.getByText(/90 秒/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /本轮都允许/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮全部允许" })).not.toBeInTheDocument();
  });

  it("shows reviewed source and file details for skill installation", async () => {
    const user = userEvent.setup();
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="skill_install"
        kind="skill_install"
        toolInput={{
          action_name: "安装 example-skill",
          source: { type: "https_archive", url: "https://example.com/skill.zip" },
          candidate: {
            name: "example-skill",
            files: [{ path: "SKILL.md", size: 42 }],
            risks: [],
          },
        }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("Skill 使用确认")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看参数" }));
    expect(screen.getByText(/example\.com\/skill\.zip/)).toBeInTheDocument();
    expect(screen.getByText(/SKILL\.md/)).toBeInTheDocument();
  });

  it("shows shell command preview for code execution", async () => {
    const user = userEvent.setup();
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "运行脚本", command: "python script.py" }}
        status="pending"
        timeoutSeconds={60}
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("代码执行确认")).toBeInTheDocument();
    expect(screen.getByText("运行脚本")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看命令" }));
    expect(screen.getByText("python script.py")).toBeInTheDocument();
    expect(screen.getByTestId("decision-deadline")).toHaveTextContent("60 秒");
  });

  it("倒计时归零后立即终结交互并显示失效状态", () => {
    vi.useFakeTimers();
    const onApprove = vi.fn();
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "构建前端", command: "node build.js" }}
        status="pending"
        timeoutSeconds={1}
        onApprove={onApprove}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText("确认已失效")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许本次" })).not.toBeInTheDocument();
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("uses PowerPoint icon for office_pptx", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="office_pptx"
        toolInput={{ action_name: "创建PPT", action: "create_blank", path: "a.pptx" }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("创建PPT")).toBeInTheDocument();
  });

  it("restricts Builder once and always approval actions", () => {
    const { rerender } = render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="shell_execute"
        toolInput={{ action_name: "检查环境", command: "pwd" }}
        status="pending"
        approvalMode="once"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "允许本次" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "本轮都允许执行命令" })).toBeInTheDocument();

    rerender(
      <ToolPermissionCard
        approvalId="a2"
        toolName="shell_execute"
        toolInput={{ action_name: "检查环境", command: "pwd" }}
        status="pending"
        approvalMode="always"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮都允许执行命令" })).not.toBeInTheDocument();
  });
});

describe("Rule proposal approval", () => {
  it("shows only Host diff, allow once and deny", () => {
    render(
      <ToolPermissionCard
        approvalId="rule-1"
        toolName="rule_proposal"
        kind="rule_proposal_approval"
        approvalScope="single_call"
        approvalMode="once"
        turnWideAllowed
        toolInput={{
          proposal_id: "proposal-1",
          workspace_uuid: "workspace-group",
          member_id: "member-api",
          member_name: "api",
          target_path: "services/api/AGENTS.override.md",
          source_layer: "workspace",
          scope_root: "services/api",
          target_kind: "override",
          target_backend: "remote",
          before_exists: true,
          before_hash: `sha256:${"a".repeat(64)}`,
          after_hash: `sha256:${"b".repeat(64)}`,
          proposal_revision: `sha256:${"c".repeat(64)}`,
          chain_revision: `sha256:${"d".repeat(64)}`,
          unified_diff:
            "--- a/services/api/AGENTS.override.md\n+++ b/services/api/AGENTS.override.md\n@@ -1,1 +1,1 @@\n-old\n+new\n",
          tracked: true,
          inherited_rules: [
            {
              relative_path: "AGENTS.md",
              source_kind: "workspace_root",
              scope_root: ".",
              content_hash: `sha256:${"e".repeat(64)}`,
              deprecated_source: false,
            },
          ],
          override_impact: true,
          replaces_legacy: ["services/api/AGENT.md"],
        }}
        status="pending"
        timeoutSeconds={60}
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Host generated rule proposal diff")).toHaveTextContent("-old");
    expect(screen.getAllByText(/services\/api\/AGENTS\.override\.md/)).toHaveLength(2);
    expect(screen.getByText(/api · remote/)).toBeInTheDocument();
    expect(screen.getByTestId("decision-deadline")).toHaveTextContent("60 秒");
    expect(screen.getByText(/将覆盖同目录/)).toBeInTheDocument();
    expect(screen.getByText(/services\/api\/AGENT\.md/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
    expect(screen.queryByText(/本轮都允许/)).not.toBeInTheDocument();
    expect(screen.queryByText(/始终允许/)).not.toBeInTheDocument();
    expect(screen.queryByText(/candidate_content/)).not.toBeInTheDocument();
  });
});

describe("ToolPermissionCard 放行范围", () => {
  const renderCard = (props: Partial<Parameters<typeof ToolPermissionCard>[0]> = {}) => {
    const onApprove = vi.fn();
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="file_modify"
        toolInput={{ path: "/ws/a.ts" }}
        status="pending"
        sessionKey="file_edit"
        turnWideAllowed
        onApprove={onApprove}
        {...props}
      />,
    );
    return onApprove;
  };

  it("按钮点名放行到哪一类，不再笼统说「本轮不再询问」", () => {
    renderCard();
    expect(screen.getByRole("button", { name: "本轮都允许改文件" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮不再询问" })).not.toBeInTheDocument();
  });

  it("三个按钮各自回传对应的放行档次", async () => {
    const user = userEvent.setup();
    const onApprove = renderCard();

    await user.click(screen.getByRole("button", { name: "允许本次" }));
    await user.click(screen.getByRole("button", { name: "本轮都允许改文件" }));
    await user.click(screen.getByRole("button", { name: "本轮全部允许" }));
    await user.click(screen.getByRole("button", { name: "拒绝" }));

    expect(onApprove.mock.calls).toEqual([
      [true, "once"],
      [true, "category"],
      [true, "turn"],
      [false],
    ]);
  });

  it("不可总放行的类别不给总放行按钮（装技能仍需逐次点头）", () => {
    renderCard({
      toolName: "skill_install",
      toolInput: { action_name: "安装技能", action: "commit" },
      sessionKey: "skill_install",
      turnWideAllowed: false,
    });
    expect(screen.getByRole("button", { name: "本轮都允许安装技能" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮全部允许" })).not.toBeInTheDocument();
  });

  it("single_call 仅显示允许本次和拒绝", async () => {
    const user = userEvent.setup();
    const onApprove = renderCard({ approvalScope: "single_call" });

    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮都允许改文件" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮全部允许" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "允许本次" }));
    await user.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onApprove.mock.calls).toEqual([[true, "once"], [false]]);
  });

  it("缺 sessionKey 时按工具名兜底措辞，不退化成裸工具名", () => {
    renderCard({ toolName: "shell_execute", sessionKey: undefined });
    expect(screen.getByRole("button", { name: "本轮都允许执行命令" })).toBeInTheDocument();
  });
});

/**
 * 确认卡只回答"让不让它写"。改动内容归紧邻的 `FileToolCallCard` 展示，卡片里既不
 * 内嵌 diff，也不再提供跳去编辑器看 diff 的入口——那会把用户正看的标签顶掉。
 */
describe("ToolPermissionCard 不重复展示文件改动", () => {
  it("文件改动确认卡不给查看 diff 的入口", () => {
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="file_modify"
        toolInput={{ path: "/ws/a.ts", old_text: "const a = 1;", new_text: "const a = 2;" }}
        status="pending"
        kind="file_edit"
        sessionKey="file_edit"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.getByText("文件修改确认")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /diff|改动/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看参数" })).not.toBeInTheDocument();
  });
});
