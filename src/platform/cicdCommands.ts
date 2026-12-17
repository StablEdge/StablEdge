/**
 * CI/CD 域命令的 args / result 契约。
 *
 * 与 `gitForgeCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends
 * CicdCommandContracts` 合并；命令名常量集中登记在 `commands.ts` 的 `CMD` 字典。
 * 所有命令都以仓库根 `rootPath` 定位项目，宿主按本窗口工作区边界校验。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

/** 生成签名的位置参数元组。 */
type P<K extends keyof G> = Parameters<G[K]>;
/** 生成签名的成功返回体（`null` 压回 `void`）。 */
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface CicdCommandContracts {
  // ---- 只读：项目对齐 / 任务 / 运行 / 日志 ----
  /** 当前项目与 CI 平台的对齐结果（平台、账号、是否可写、是否有 CI 配置）。 */
  cicd_project: { args: { rootPath: P<"cicdProject">[0] }; result: R<"cicdProject"> };
  /** 项目设置：以哪个远端为准、用哪个账号（`null` 恢复自动）；写账号作用域数据，需带作用域令牌。 */
  cicd_project_set: {
    args: {
      rootPath: P<"cicdProjectSet">[0];
      remote: P<"cicdProjectSet">[1];
      accountKey: P<"cicdProjectSet">[2];
      scopeToken: P<"cicdProjectSet">[3];
    };
    result: R<"cicdProjectSet">;
  };
  /** 本地 CI 配置列表（置顶在前，标出与远端不同的文件和 lint 提示）。 */
  cicd_workflows: { args: { rootPath: P<"cicdWorkflows">[0] }; result: R<"cicdWorkflows"> };
  /** 置顶 / 别名。 */
  cicd_workflow_pin: {
    args: {
      rootPath: P<"cicdWorkflowPin">[0];
      workflowId: P<"cicdWorkflowPin">[1];
      pinned: P<"cicdWorkflowPin">[2];
      alias: P<"cicdWorkflowPin">[3];
      scopeToken: P<"cicdWorkflowPin">[4];
    };
    result: R<"cicdWorkflowPin">;
  };
  /** 某个提交的运行与汇总状态（状态栏徽标）。 */
  cicd_commit_runs: {
    args: { rootPath: P<"cicdCommitRuns">[0]; commit: P<"cicdCommitRuns">[1] };
    result: R<"cicdCommitRuns">;
  };
  /** 最近的运行（可按分支过滤）。 */
  cicd_recent_runs: {
    args: { rootPath: P<"cicdRecentRuns">[0]; branch: P<"cicdRecentRuns">[1] };
    result: R<"cicdRecentRuns">;
  };
  /** 运行详情：任务、步骤、产物。 */
  cicd_run_detail: {
    args: { rootPath: P<"cicdRunDetail">[0]; runId: P<"cicdRunDetail">[1] };
    result: R<"cicdRunDetail">;
  };
  /** 任务日志片段（已脱敏，附带能对齐到本地的文件位置）。 */
  cicd_log_excerpt: {
    args: {
      rootPath: P<"cicdLogExcerpt">[0];
      runId: P<"cicdLogExcerpt">[1];
      jobId: P<"cicdLogExcerpt">[2];
    };
    result: R<"cicdLogExcerpt">;
  };

  // ---- 写：预检 / 手动运行 / 运行操作 / 跟踪 / 下载 ----
  /** 运行前检查（分支是否已发布、本地是否有未推送提交等）。 */
  cicd_preflight: {
    args: {
      rootPath: P<"cicdPreflight">[0];
      workflowId: P<"cicdPreflight">[1];
      branch: P<"cicdPreflight">[2];
    };
    result: R<"cicdPreflight">;
  };
  /** 手动运行；有警告项时需 `acknowledged=true`。 */
  cicd_dispatch: {
    args: {
      rootPath: P<"cicdDispatch">[0];
      workflowId: P<"cicdDispatch">[1];
      branch: P<"cicdDispatch">[2];
      inputs: P<"cicdDispatch">[3];
      acknowledged: P<"cicdDispatch">[4];
    };
    result: R<"cicdDispatch">;
  };
  /** 取消 / 重跑失败任务 / 运行手动任务（`jobId` 仅 `play_job` 需要）。 */
  cicd_run_op: {
    args: {
      rootPath: P<"cicdRunOp">[0];
      runId: P<"cicdRunOp">[1];
      op: P<"cicdRunOp">[2];
      jobId: P<"cicdRunOp">[3];
    };
    result: R<"cicdRunOp">;
  };
  /** 推送成功后登记跟踪；项目未对齐 CI 时返回 `false`。 */
  cicd_track_push: {
    args: {
      rootPath: P<"cicdTrackPush">[0];
      branch: P<"cicdTrackPush">[1];
      commit: P<"cicdTrackPush">[2];
    };
    result: R<"cicdTrackPush">;
  };
  /** 下载并解压产物，返回本地目录；进度经 `cicd_download_progress` 事件推送到本窗口。 */
  cicd_artifact_download: {
    args: {
      rootPath: P<"cicdArtifactDownload">[0];
      runId: P<"cicdArtifactDownload">[1];
      artifactId: P<"cicdArtifactDownload">[2];
    };
    result: R<"cicdArtifactDownload">;
  };

  // ---- CI/CD 对话（方案 §13.1）：以 threadId 定位，宿主校验对话所属本地项目 ----
  /** 全部 CI/CD 对话绑定。 */
  cicd_conversation_list: { args: Record<string, never>; result: R<"cicdConversationList"> };
  /** 把新对话绑定到所属本地项目里的 Git 仓库（不可改绑）；写账号作用域数据，需带作用域令牌。 */
  cicd_conversation_bind: {
    args: {
      threadId: P<"cicdConversationBind">[0];
      repoRoot: P<"cicdConversationBind">[1];
      scopeToken: P<"cicdConversationBind">[2];
    };
    result: R<"cicdConversationBind">;
  };
  /** 本地项目里可绑定的仓库根：项目根本身在前，再列项目内的独立子仓库。 */
  cicd_repo_candidates: {
    args: { workspaceUuid: P<"cicdRepoCandidates">[0] };
    result: R<"cicdRepoCandidates">;
  };
}
