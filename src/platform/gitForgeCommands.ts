/**
 * git 域与代码托管平台（forge）域命令的 args / result 契约，另含连接与账号中心的只读总览。
 *
 * 从 `commands.ts` 拆出以控制其体积，经 `interface CommandContracts extends
 * GitForgeCommandContracts` 合并，调用方仍写 `invokeCmd(CMD.GIT_COMMIT, ...)`。
 * 命令名常量仍集中登记在 `commands.ts` 的 `CMD` 字典（§2.5，`check:structure`
 * 按该字典核对宿主注册表）；这里的键是同一组 wire 名，写错时调用点的
 * `invokeCmd(CMD.X, ...)` 会因查不到契约而类型报错。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

/** 生成签名的位置参数元组。 */
type P<K extends keyof G> = Parameters<G[K]>;
/** 生成签名的成功返回体（`null` 压回 `void`）。 */
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface GitForgeCommandContracts {
  // ---- git 域：状态与基线（只读） ----
  /** 工作区根的 git 改动状态；非仓库 / git 不存在为正常态（is_repo=false）。 */
  git_status: { args: { root: P<"gitStatus">[0] }; result: R<"gitStatus"> };
  /** 文件在 HEAD 的基线内容；未跟踪为正常态（found=false）。 */
  git_file_baseline: { args: { path: P<"gitFileBaseline">[0] }; result: R<"gitFileBaseline"> };
  /** 确保目录是 git 仓库（非仓库则 init + 首提建立 HEAD）；已是仓库则幂等。 */
  git_ensure_repo: {
    args: { root: P<"gitEnsureRepo">[0]; identity: P<"gitEnsureRepo">[1] };
    result: R<"gitEnsureRepo">;
  };

  // ---- git 域：分支 / 同步 / 工作树 ----
  /** 列出本地 / 远程分支（只读本地 refs）。 */
  git_branches: { args: { root: P<"gitBranches">[0] }; result: R<"gitBranches"> };
  /** 切换 / 新建分支；目录里有对话或子代理在跑且未确认时返回 `GIT_OPS_WORKSPACE_ACTIVE`。 */
  git_switch_branch: {
    args: {
      root: P<"gitSwitchBranch">[0];
      request: P<"gitSwitchBranch">[1];
      confirmed: P<"gitSwitchBranch">[2];
    };
    result: R<"gitSwitchBranch">;
  };
  /** 恢复一条自动暂存（按提交号定位）。 */
  git_stash_restore: {
    args: {
      root: P<"gitStashRestore">[0];
      commit: P<"gitStashRestore">[1];
      confirmed: P<"gitStashRestore">[2];
    };
    result: R<"gitStashRestore">;
  };
  /** 获取远端最新状态。 */
  git_fetch: { args: { root: P<"gitFetch">[0]; remote: P<"gitFetch">[1] }; result: R<"gitFetch"> };
  /** 拉取当前分支的上游（默认只快进）。 */
  git_pull: {
    args: { root: P<"gitPull">[0]; mode: P<"gitPull">[1]; confirmed: P<"gitPull">[2] };
    result: R<"gitPull">;
  };
  /** 某个根目录下正在运行的对话 / 子代理（二次确认的数据来源）。 */
  git_workspace_activity: {
    args: { root: P<"gitWorkspaceActivity">[0] };
    result: R<"gitWorkspaceActivity">;
  };
  /** 为分支打开工作树（已有则复用）。 */
  git_worktree_open_branch: {
    args: { root: P<"gitWorktreeOpenBranch">[0]; request: P<"gitWorktreeOpenBranch">[1] };
    result: R<"gitWorktreeOpenBranch">;
  };
  /** 本项目的分支工作树与 Fork 对话工作树。 */
  git_worktree_list: { args: { root: P<"gitWorktreeList">[0] }; result: R<"gitWorktreeList"> };
  /** 关闭分支工作树（分支保留）。 */
  git_worktree_close: {
    args: {
      root: P<"gitWorktreeClose">[0];
      id: P<"gitWorktreeClose">[1];
      confirmed: P<"gitWorktreeClose">[2];
    };
    result: R<"gitWorktreeClose">;
  };
  /** 把对话绑定到分支工作树。 */
  git_worktree_bind_thread: {
    args: {
      root: P<"gitWorktreeBindThread">[0];
      id: P<"gitWorktreeBindThread">[1];
      threadId: P<"gitWorktreeBindThread">[2];
      confirmed: P<"gitWorktreeBindThread">[3];
    };
    result: R<"gitWorktreeBindThread">;
  };
  /** 把对话移出分支工作树。 */
  git_worktree_unbind_thread: {
    args: {
      root: P<"gitWorktreeUnbindThread">[0];
      threadId: P<"gitWorktreeUnbindThread">[1];
      confirmed: P<"gitWorktreeUnbindThread">[2];
    };
    result: R<"gitWorktreeUnbindThread">;
  };

  // ---- git 域：提交 / 推送 / 远端 ----
  /** 提交勾选文件或完成合并；无改动 `GIT_OPS_NOTHING_TO_COMMIT`，钩子失败 `GIT_OPS_HOOK_FAILED`。 */
  git_commit: {
    args: { root: P<"gitCommit">[0]; request: P<"gitCommit">[1] };
    result: R<"gitCommit">;
  };
  /** 取消该仓库正在执行的提交钩子 / fetch / pull / push。 */
  git_cancel: { args: { root: P<"gitCancel">[0] }; result: R<"gitCancel"> };
  /** 推送当前分支；落后上游时返回 `GIT_OPS_BEHIND_UPSTREAM`。 */
  git_push: { args: { root: P<"gitPush">[0]; request: P<"gitPush">[1] }; result: R<"gitPush"> };
  /** 推送当前分支到所有远端并汇总每个地址的结果。 */
  git_push_all: { args: { root: P<"gitPushAll">[0] }; result: R<"gitPushAll"> };
  /** 当前仓库生效的提交身份与来源。 */
  git_identity_get: { args: { root: P<"gitIdentityGet">[0] }; result: R<"gitIdentityGet"> };
  /** 写入提交身份（默认只写当前仓库）。 */
  git_identity_set: {
    args: { root: P<"gitIdentitySet">[0]; identity: P<"gitIdentitySet">[1] };
    result: R<"gitIdentitySet">;
  };
  /** 给远端添加一个推送地址。 */
  git_push_url_add: {
    args: {
      root: P<"gitPushUrlAdd">[0];
      remote: P<"gitPushUrlAdd">[1];
      url: P<"gitPushUrlAdd">[2];
    };
    result: R<"gitPushUrlAdd">;
  };
  /** 移除一个推送地址。 */
  git_push_url_remove: {
    args: {
      root: P<"gitPushUrlRemove">[0];
      remote: P<"gitPushUrlRemove">[1];
      url: P<"gitPushUrlRemove">[2];
    };
    result: R<"gitPushUrlRemove">;
  };
  /** 添加远端（发布到新仓库）。 */
  git_remote_add: {
    args: { root: P<"gitRemoteAdd">[0]; name: P<"gitRemoteAdd">[1]; url: P<"gitRemoteAdd">[2] };
    result: R<"gitRemoteAdd">;
  };
  /** AI 起草提交信息 / 合并请求描述；按传入的模型计费。 */
  git_commit_message_suggest: {
    args: { root: P<"gitCommitMessageSuggest">[0]; request: P<"gitCommitMessageSuggest">[1] };
    result: R<"gitCommitMessageSuggest">;
  };

  // ---- forge 域（代码托管平台联动） ----
  /** 已连接的代码托管账号（只含账号名、主机、权限与令牌掩码）。 */
  forge_accounts_list: { args: Record<string, never>; result: R<"forgeAccountsList"> };
  /** 用个人令牌连接账号：宿主校验后写入 Keyring，从不回传令牌。 */
  forge_account_add: {
    args: {
      platform: P<"forgeAccountAdd">[0];
      host: P<"forgeAccountAdd">[1];
      token: P<"forgeAccountAdd">[2];
      allowInsecureHttp: P<"forgeAccountAdd">[3];
      scopeToken: P<"forgeAccountAdd">[4];
    };
    result: R<"forgeAccountAdd">;
  };
  /** 断开账号并删除 Keyring 条目，返回剩余账号。 */
  forge_account_remove: {
    args: { key: P<"forgeAccountRemove">[0]; scopeToken: P<"forgeAccountRemove">[1] };
    result: R<"forgeAccountRemove">;
  };
  /** GitHub 设备码登录：返回 user_code 与验证地址（仅 github.com；其余平台 `FORGE_NOT_SUPPORTED`）。 */
  forge_oauth_start: {
    args: {
      platform: P<"forgeOauthStart">[0];
      host: P<"forgeOauthStart">[1];
      scopeToken: P<"forgeOauthStart">[2];
    };
    result: R<"forgeOauthStart">;
  };
  /** 查询设备码登录；完成时宿主校验并写入 Keyring，返回账号（从不回传令牌）。 */
  forge_oauth_poll: {
    args: { flowId: P<"forgeOauthPoll">[0]; scopeToken: P<"forgeOauthPoll">[1] };
    result: R<"forgeOauthPoll">;
  };
  /** 取消设备码登录（停止宿主轮询，幂等）。 */
  forge_oauth_cancel: {
    args: { flowId: P<"forgeOauthCancel">[0] };
    result: R<"forgeOauthCancel">;
  };
  /**
   * 从 GitHub CLI 导入账号（github.com 或 GitHub Enterprise Server）：宿主读 gh 在这台服务器上的令牌、
   * 校验后另存 Keyring 副本，从不回传令牌。`reference` 为真是「跟随 GitHub CLI 的登录」：存下的令牌
   * 只当缓存，宿主每次使用前向 gh 核对。
   */
  forge_gh_import: {
    args: {
      host: P<"forgeGhImport">[0];
      reference: P<"forgeGhImport">[1];
      allowInsecureHttp: P<"forgeGhImport">[2];
      scopeToken: P<"forgeGhImport">[3];
    };
    result: R<"forgeGhImport">;
  };
  /** 从 GitLab CLI 导入账号（gitlab.com 或自建）：只导用个人令牌登录的，校验后另存 Keyring 副本。 */
  forge_glab_import: {
    args: {
      host: P<"forgeGlabImport">[0];
      allowInsecureHttp: P<"forgeGlabImport">[1];
      scopeToken: P<"forgeGlabImport">[2];
    };
    result: R<"forgeGlabImport">;
  };
  /** 可创建仓库的个人 / 组织 / 群组命名空间。 */
  forge_namespaces: {
    args: { root: P<"forgeNamespaces">[0]; account: P<"forgeNamespaces">[1] };
    result: R<"forgeNamespaces">;
  };
  /** 创建空的远端仓库（或使用已有仓库），返回克隆地址；不执行 git。 */
  forge_repo_create: {
    args: {
      root: P<"forgeRepoCreate">[0];
      account: P<"forgeRepoCreate">[1];
      namespace: P<"forgeRepoCreate">[2];
      name: P<"forgeRepoCreate">[3];
      visibility: P<"forgeRepoCreate">[4];
      protocol: P<"forgeRepoCreate">[5];
      useExisting: P<"forgeRepoCreate">[6];
    };
    result: R<"forgeRepoCreate">;
  };
  /** 查当前分支已打开的合并请求。 */
  forge_merge_request_find: {
    args: { root: P<"forgeMergeRequestFind">[0]; source: P<"forgeMergeRequestFind">[1] };
    result: R<"forgeMergeRequestFind">;
  };
  /** 创建合并请求（同仓库分支）。 */
  forge_merge_request_create: {
    args: {
      root: P<"forgeMergeRequestCreate">[0];
      source: P<"forgeMergeRequestCreate">[1];
      target: P<"forgeMergeRequestCreate">[2];
      title: P<"forgeMergeRequestCreate">[3];
      body: P<"forgeMergeRequestCreate">[4];
      draft: P<"forgeMergeRequestCreate">[5];
    };
    result: R<"forgeMergeRequestCreate">;
  };
  /** 提交的 CI 汇总与运行页面链接。 */
  forge_ci_status: {
    args: { root: P<"forgeCiStatus">[0]; commit: P<"forgeCiStatus">[1] };
    result: R<"forgeCiStatus">;
  };
  /**
   * 连接与账号中心的总览（只读）：全部平台的目录、已保存的身份、各用途指向哪和实际用的是谁，
   * 不含令牌或密钥。IM 渠道的账号不在这里，由前端从远端控制的状态补到对应的平台卡片下。
   */
  connect_hub_overview: { result: R<"connectHubOverview"> };

  // ---- git 域：合并与冲突处理 ----
  /** 把分支合并到当前分支；有冲突时返回 `conflicted` 而非错误。 */
  git_merge: {
    args: { root: P<"gitMerge">[0]; request: P<"gitMerge">[1]; confirmed: P<"gitMerge">[2] };
    result: R<"gitMerge">;
  };
  /** 中止合并，回到合并前。 */
  git_merge_abort: {
    args: { root: P<"gitMergeAbort">[0]; confirmed: P<"gitMergeAbort">[1] };
    result: R<"gitMergeAbort">;
  };
  /** 标记冲突文件已解决；仍含冲突标记需 `force`。 */
  git_mark_resolved: {
    args: {
      root: P<"gitMarkResolved">[0];
      paths: P<"gitMarkResolved">[1];
      force: P<"gitMarkResolved">[2];
    };
    result: R<"gitMarkResolved">;
  };
  /** 按提交号删除一条暂存。 */
  git_stash_drop: {
    args: { root: P<"gitStashDrop">[0]; commit: P<"gitStashDrop">[1] };
    result: R<"gitStashDrop">;
  };
  /** 「让 Agent 处理」的背景事实。 */
  git_assist_context: {
    args: { root: P<"gitAssistContext">[0]; request: P<"gitAssistContext">[1] };
    result: R<"gitAssistContext">;
  };
}
