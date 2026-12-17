//! `cicd` 域的 `SerializableError.code` 常量（单一来源）。
//!
//! 账号 / 令牌 / 限流 / 网络类错误沿用 `forge::codes`（`FORGE_*`）；这里只放 CI/CD 自有的。
//! 与前端 `src/platform/cicdErrorCodes.ts` 一一对齐，登记见 `docs/error-codes.md`「CI/CD」一节。

/// 当前项目没有可识别的远端，或远端平台不提供 CI 接口（如 Gitee）。
pub const NOT_AVAILABLE: &str = "CICD_NOT_AVAILABLE";

/// 同一远端主机有多个账号，需要用户先为项目选一个。
pub const ACCOUNT_CHOICE_REQUIRED: &str = "CICD_ACCOUNT_CHOICE_REQUIRED";

/// 令牌只有只读权限，不能运行 / 取消 / 重跑。
pub const READ_ONLY: &str = "CICD_READ_ONLY";

/// 运行、任务、workflow 或产物不存在（含已过期的产物）。
pub const NOT_FOUND: &str = "CICD_NOT_FOUND";

/// 预检未通过（分支未发布等），`message` 说明原因。
pub const PRECHECK_FAILED: &str = "CICD_PRECHECK_FAILED";

/// 该任务不支持手动运行（没有 `workflow_dispatch`）。
pub const NOT_DISPATCHABLE: &str = "CICD_NOT_DISPATCHABLE";

/// 平台拒绝了触发参数（如 GitLab 限制了谁可以传变量）。
pub const INPUTS_REJECTED: &str = "CICD_INPUTS_REJECTED";

/// 产物超过体积上限、下载中断或写入失败。
pub const DOWNLOAD_FAILED: &str = "CICD_DOWNLOAD_FAILED";

/// 项目绑定 / 跟踪记录读写失败。
pub const STORE_FAILED: &str = "CICD_STORE_FAILED";

/// Agent 在这个对话里的 CI/CD 写操作次数已达上限（`constants::AGENT_RUN_LIMIT_PER_THREAD`）。
pub const AGENT_LIMIT_REACHED: &str = "CICD_AGENT_LIMIT_REACHED";

/// 绑定 CI/CD 对话：对话不存在（尚未落库或已删除）。
pub const THREAD_NOT_FOUND: &str = "CICD_THREAD_NOT_FOUND";

/// 绑定 CI/CD 对话：对话不属于本地项目（全局 / SSH / 联调组，或项目已删除）。
pub const THREAD_NOT_LOCAL: &str = "CICD_THREAD_NOT_LOCAL";

/// 绑定 CI/CD 对话：仓库目录不存在或不在对话所属项目之内。
pub const REPO_OUTSIDE_PROJECT: &str = "CICD_REPO_OUTSIDE_PROJECT";

/// 绑定 CI/CD 对话：目录不是 Git 仓库根（目录本身没有 `.git`）。
pub const NOT_A_REPO: &str = "CICD_NOT_A_REPO";

/// 绑定 CI/CD 对话：这个对话已经绑定过仓库（不可改绑）。
pub const ALREADY_BOUND: &str = "CICD_ALREADY_BOUND";

/// CI/CD 对话每轮上下文取数超时（只写进上下文，不返回给前端）。
pub const CONTEXT_TIMEOUT: &str = "CICD_CONTEXT_TIMEOUT";

/// 本对话第一次向终端注入代码托管令牌（`GH_TOKEN` / `GITLAB_TOKEN`），需要用户先确认一次。
pub const TOKEN_GRANT_REQUIRED: &str = "CICD_TOKEN_GRANT_REQUIRED";

/// 代码托管令牌条目的值在账号里，设置页不能查看。
pub const TOKEN_ENV_READONLY: &str = "CICD_TOKEN_ENV_READONLY";
