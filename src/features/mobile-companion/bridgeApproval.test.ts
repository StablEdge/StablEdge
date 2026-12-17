import { describe, expect, it } from "vitest";
import { APPROVAL_LIMITS, approvalDetail } from "./bridgeApproval";
import { jsonBytes } from "./snapshot";

// 这个文件不初始化文案表（有用例要验「查不到显示名时退回工具名」）；
// 带固定词句的卡片在 bridgeApproval.text.test.ts。
const meta = (toolName: string, toolInput: Record<string, unknown>, extra = {}) => ({
  approvalId: "ap1",
  status: "pending",
  toolName,
  toolInput,
  ...extra,
});

describe("approvalDetail: shell", () => {
  it("sends the full command with its working directory and secret env names", () => {
    const detail = approvalDetail(
      meta("terminal", {
        action: "execute",
        action_name: "清理构建",
        command: "cd build &&\n  rm -rf dist",
        working_directory: "/repo",
        secret_env: ["GITHUB_TOKEN"],
      }),
    );
    expect(detail).toEqual({
      kind: "shell",
      action: "清理构建",
      target: "/repo",
      detail: "cd build &&\n  rm -rf dist",
      risk: { level: "normal", codes: ["secret_env:GITHUB_TOKEN"] },
      scope: "standard",
      allow: true,
    });
  });

  it("truncates long commands, keeps newlines, and carries Focus risk from metadata", () => {
    const command = `echo start\n${"x".repeat(3000)}`;
    const detail = approvalDetail(
      meta(
        "shell_execute",
        { command },
        { riskLevel: "high", riskReason: "删除生产数据", subagentLabel: "researcher-2" },
      ),
    );
    expect(detail.detail?.length).toBe(APPROVAL_LIMITS.DETAIL);
    expect(detail.detail?.startsWith("echo start\nxxx")).toBe(true);
    expect(detail.detail?.endsWith("…")).toBe(true);
    expect(detail.truncated).toBe(true);
    expect(detail.risk).toEqual({ level: "high", codes: [], reason: "删除生产数据" });
    expect(detail.origin).toEqual({ subagent: "researcher-2" });
    // 工具名查不到显示名时退回工具名。
    expect(detail.action).toBe("shell_execute");
    expect(jsonBytes(detail)).toBeLessThan(4096);
  });

  it("shows the script path when there is no command", () => {
    const detail = approvalDetail(
      meta("terminal", { action: "execute", script_path: "scripts/run.py", action_name: "跑" }),
    );
    expect(detail.detail).toBe("scripts/run.py");
    expect(detail.target).toBeUndefined();
  });

  it("marks single-call approvals", () => {
    const detail = approvalDetail(
      meta("terminal", { action: "execute", command: "ls" }, { approvalScope: "single_call" }),
    );
    expect(detail.scope).toBe("single_call");
  });
});

describe("approvalDetail: file edits", () => {
  it("diffs old_text/new_text, dropping shared lines", () => {
    const detail = approvalDetail(
      meta(
        "text_file",
        {
          action: "modify",
          action_name: "改配置",
          path: "/repo/a.ts",
          old_text: "const a = 1;\nconst b = 2;\nconst c = 3;",
          new_text: "const a = 1;\nconst b = 20;\nconst d = 4;\nconst c = 3;",
        },
        { kind: "file_edit" },
      ),
    );
    expect(detail).toMatchObject({
      kind: "file",
      action: "改配置",
      target: "/repo/a.ts",
      diff: {
        add: 2,
        del: 1,
        preview: "- const b = 2;\n+ const b = 20;\n+ const d = 4;",
      },
      allow: true,
    });
    expect(detail.detail).toBeUndefined();
    expect(detail.truncated).toBeUndefined();
  });

  it("counts every created line but caps the preview", () => {
    const content = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
    const detail = approvalDetail(
      meta("text_file", { action: "create", path: "big.txt", content }, { kind: "file_edit" }),
    );
    expect(detail.diff?.add).toBe(400);
    expect(detail.diff?.del).toBe(0);
    expect(detail.diff?.preview.length).toBeLessThanOrEqual(APPROVAL_LIMITS.DIFF_PREVIEW);
    expect(detail.diff?.preview.startsWith("+ line 0\n+ line 1")).toBe(true);
    expect(detail.diff?.truncated).toBe(true);
    expect(detail.truncated).toBe(true);
  });

  it("handles edits[] and delete_text", () => {
    const edits = approvalDetail(
      meta(
        "text_file",
        {
          path: "a.md",
          edits: [
            { old_text: "a", new_text: "b" },
            { old_text: "c", new_text: "d" },
          ],
        },
        { kind: "file_edit" },
      ),
    );
    expect(edits.diff).toEqual({ add: 2, del: 2, preview: "- a\n+ b\n  ⋯\n- c\n+ d" });
    const deleted = approvalDetail(
      meta("text_file", { path: "a.md", delete_text: "gone\nalso" }, { kind: "file_edit" }),
    );
    expect(deleted.diff).toEqual({ add: 0, del: 2, preview: "- gone\n- also" });
  });
});

describe("approvalDetail: other categories", () => {
  it("memory: scope/kind/title and the summary", () => {
    const detail = approvalDetail(
      meta("memory", {
        action: "update",
        scope: "project",
        kind: "deep",
        current_kind: "experience",
        title: "构建约束",
        summary: "不要打包",
        summary_truncated: true,
        text_chars: 400,
        tags: ["build"],
      }),
    );
    expect(detail).toMatchObject({
      kind: "memory",
      target: "project/experience→deep/构建约束",
      detail: "不要打包\n#build",
      truncated: true,
    });
  });

  it("knowledge: update hunks become a diff; rename shows old → new", () => {
    const update = approvalDetail(
      meta("knowledge", {
        action: "update",
        name: "部署手册",
        before_chars: 10,
        after_chars: 12,
        hunks: [{ before: "旧", after: "新" }],
        omitted_hunks: 1,
      }),
    );
    expect(update).toMatchObject({
      kind: "knowledge",
      target: "部署手册",
      detail: "10 → 12",
      diff: { add: 1, del: 1, preview: "- 旧\n+ 新", truncated: true },
      truncated: true,
    });
    const rename = approvalDetail(
      meta("knowledge", { action: "rename", old_name: "A", new_name: "B" }),
    );
    expect(rename.target).toBe("A → B");
  });

  it("rule proposals: target path and the unified diff, single call", () => {
    const sha = "sha256:abc";
    const detail = approvalDetail(
      meta("rule_proposal", {
        proposal_id: "p1",
        workspace_uuid: "w1",
        member_id: "m1",
        member_name: "main",
        target_path: "AGENTS.md",
        scope_root: "",
        target_kind: "agents",
        target_backend: "local",
        before_hash: sha,
        after_hash: sha,
        proposal_revision: sha,
        chain_revision: sha,
        unified_diff: "--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1,2 @@\n keep\n+added\n",
        inherited_rules: [],
        replaces_legacy: [],
        override_impact: true,
      }),
    );
    expect(detail).toMatchObject({
      kind: "rule",
      target: "AGENTS.md",
      diff: { add: 1, del: 0, preview: "  keep\n+ added" },
      risk: { level: "normal", codes: ["override_impact"] },
      scope: "single_call",
    });
  });

  it("anything else falls back to compact JSON without action_name", () => {
    const detail = approvalDetail(
      meta("plugin_worker", { action_name: "跑插件", payload: "y".repeat(2000) }),
    );
    expect(detail.kind).toBe("other");
    expect(detail.action).toBe("跑插件");
    expect(detail.detail?.startsWith('{"payload":"yyy')).toBe(true);
    expect(detail.detail?.length).toBe(APPROVAL_LIMITS.DETAIL);
    expect(detail.truncated).toBe(true);
  });
});
