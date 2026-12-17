/**
 * cicd 域（CI/CD：项目对齐 / 手动运行 / 运行操作 / 产物）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与宿主 `src-tauri/src/cicd/codes.rs` 一一对齐；调用方一律经 `ERROR_CODE.CICD_*` 引用。
 * 账号 / 令牌 / 限流 / 网络类错误沿用 `FORGE_*`。登记见 `docs/error-codes.md`「CI/CD」一节。
 */
export const CICD_ERROR = {
  /** 当前项目没有可识别的远端，或远端平台不提供 CI 接口（如 Gitee）。 */
  CICD_NOT_AVAILABLE: "CICD_NOT_AVAILABLE",
  /** 同一远端主机有多个账号，需要先为项目选一个。 */
  CICD_ACCOUNT_CHOICE_REQUIRED: "CICD_ACCOUNT_CHOICE_REQUIRED",
  /** 令牌只有只读权限，不能运行 / 取消 / 重跑。 */
  CICD_READ_ONLY: "CICD_READ_ONLY",
  /** 运行、任务、workflow 或产物不存在（含已过期的产物）。 */
  CICD_NOT_FOUND: "CICD_NOT_FOUND",
  /** 运行前检查未通过，或有警告项尚未确认。 */
  CICD_PRECHECK_FAILED: "CICD_PRECHECK_FAILED",
  /** 该任务没有声明手动触发。 */
  CICD_NOT_DISPATCHABLE: "CICD_NOT_DISPATCHABLE",
  /** 平台拒绝了触发参数。 */
  CICD_INPUTS_REJECTED: "CICD_INPUTS_REJECTED",
  /** 产物超过体积上限、下载中断或写入失败。 */
  CICD_DOWNLOAD_FAILED: "CICD_DOWNLOAD_FAILED",
  /** 项目绑定 / 跟踪记录读写失败。 */
  CICD_STORE_FAILED: "CICD_STORE_FAILED",
  /** Agent 在一个对话里的 CI/CD 写操作已达上限；只经 `/secure/cicd` 返回给 Agent，界面不会收到。 */
  CICD_AGENT_LIMIT_REACHED: "CICD_AGENT_LIMIT_REACHED",
  /** 绑定 CI/CD 对话：对话不存在。 */
  CICD_THREAD_NOT_FOUND: "CICD_THREAD_NOT_FOUND",
  /** 绑定 CI/CD 对话：对话不属于本地项目（全局 / SSH / 联调组）。 */
  CICD_THREAD_NOT_LOCAL: "CICD_THREAD_NOT_LOCAL",
  /** 绑定 CI/CD 对话：仓库不在对话所属项目之内。 */
  CICD_REPO_OUTSIDE_PROJECT: "CICD_REPO_OUTSIDE_PROJECT",
  /** 绑定 CI/CD 对话：目录不是 Git 仓库根。 */
  CICD_NOT_A_REPO: "CICD_NOT_A_REPO",
  /** 绑定 CI/CD 对话：对话已绑定过仓库，不能改绑。 */
  CICD_ALREADY_BOUND: "CICD_ALREADY_BOUND",
  /** CI/CD 对话每轮上下文取数超时；只写进 Agent 上下文，界面命令不会返回。 */
  CICD_CONTEXT_TIMEOUT: "CICD_CONTEXT_TIMEOUT",
  /** 对话第一次向终端注入 GH_TOKEN / GITLAB_TOKEN，需要用户确认；只经网关返回给 Agent。 */
  CICD_TOKEN_GRANT_REQUIRED: "CICD_TOKEN_GRANT_REQUIRED",
  /** 代码托管令牌条目不能在设置页查看值。 */
  CICD_TOKEN_ENV_READONLY: "CICD_TOKEN_ENV_READONLY",
} as const;
