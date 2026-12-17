/**
 * issues 域（本机任务：派发 / 投递 / 验收 / 授权）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与宿主 `src-tauri/src/issues/codes.rs` 一一对齐；登记见 `docs/error-codes.md`「任务（issue）」一节。
 */
export const ISSUE_ERROR = {
  /** `issues.db` 打开或读写失败（可重试）。 */
  ISSUE_STORE_FAILED: "ISSUE_STORE_FAILED",
  /** 入参不合法（空标题、未知负责人、关联格式不对等）。 */
  ISSUE_INVALID_INPUT: "ISSUE_INVALID_INPUT",
  /** 标题 / 描述 / 验收标准 / 备注超过字数上限。 */
  ISSUE_TEXT_TOO_LONG: "ISSUE_TEXT_TOO_LONG",
  ISSUE_NOT_FOUND: "ISSUE_NOT_FOUND",
  /** 当前状态不允许这个操作（已结束、不在待验收、没有待批越档等）。 */
  ISSUE_STATE: "ISSUE_STATE",
  /** 调用的会话不是这个任务的执行者或验收人（只经 `/secure/issue` 返回给 Agent）。 */
  ISSUE_NOT_ASSIGNED: "ISSUE_NOT_ASSIGNED",
  /** 验收会话与执行会话是同一个（或在同一条归属链上）。 */
  ISSUE_REVIEWER_IS_ASSIGNEE: "ISSUE_REVIEWER_IS_ASSIGNEE",
  /** 任务已被停止，不能再被消息唤醒或恢复，只能重新派发。 */
  ISSUE_STOPPED: "ISSUE_STOPPED",
  /** 超过恢复期，只能重新派发。 */
  ISSUE_RESUME_EXPIRED: "ISSUE_RESUME_EXPIRED",
  /** 普通用户消息投递只允许本人发起（宿主内部断言）。 */
  ISSUE_ACTOR_NOT_SELF: "ISSUE_ACTOR_NOT_SELF",
  /** 选的档位不能授予（改生产）。 */
  ISSUE_TIER_NOT_GRANTABLE: "ISSUE_TIER_NOT_GRANTABLE",
  /** 授权重校不通过（策略变了、已撤回等），授权已吊销。 */
  ISSUE_MANDATE_DENIED: "ISSUE_MANDATE_DENIED",
  /** 投递认领已过期或已结算。 */
  ISSUE_CLAIM_STALE: "ISSUE_CLAIM_STALE",
  /** Gateway fail-closed：请求带的会话查不到，按默认档拒绝推送 / 开 PR / 合并。 */
  ISSUE_GATE_THREAD_UNKNOWN: "ISSUE_GATE_THREAD_UNKNOWN",
  /** Gateway fail-closed：父对话查不到，归属链断了。 */
  ISSUE_GATE_PARENT_MISSING: "ISSUE_GATE_PARENT_MISSING",
  /** Gateway fail-closed：归属链成环或层数过多。 */
  ISSUE_GATE_CHAIN_INVALID: "ISSUE_GATE_CHAIN_INVALID",
  /** Gateway fail-closed：读取会话归属（`user.db`）失败。 */
  ISSUE_GATE_LOOKUP_FAILED: "ISSUE_GATE_LOOKUP_FAILED",
  /** Gateway fail-closed：任务库打不开或读写失败。 */
  ISSUE_GATE_STORE_UNREADABLE: "ISSUE_GATE_STORE_UNREADABLE",
  /** Gateway fail-closed：任务库正被别的写事务占着，短等待后仍拿不到读锁，稍后重试即可。 */
  ISSUE_GATE_STORE_BUSY: "ISSUE_GATE_STORE_BUSY",
  /** 受任务约束的会话不能做浏览器写动作（点击、输入、执行 JS、登录），不转「等我审」。 */
  ISSUE_BROWSER_WRITE_DENIED: "ISSUE_BROWSER_WRITE_DENIED",
  /** 外部任务会话不能申请、查看或使用密钥环境变量（Q315：放开的是执行能力，不交出密钥）。 */
  ISSUE_SECRET_ENV_DENIED: "ISSUE_SECRET_ENV_DENIED",
  /** 这条系统提醒已经转成过任务；`details.key` 是已有任务 id。 */
  ISSUE_ALREADY_CONVERTED: "ISSUE_ALREADY_CONVERTED",
  /** Q322 本人开始做 / 停下：负责人不是本人（Agent 负责或带着执行会话）。 */
  ISSUE_NOT_SELF_OWNED: "ISSUE_NOT_SELF_OWNED",

  // ---- 双向同步（41-4） ----
  /** 绑定保存时基准版本号对不上（别处改过），先重读再保存。 */
  ISSUE_SYNC_CONFLICT: "ISSUE_SYNC_CONFLICT",
  /** 当前版本不提供这个平台（个人版只有 GitHub），或适配器还没就绪。 */
  ISSUE_SYNC_UNAVAILABLE: "ISSUE_SYNC_UNAVAILABLE",
  /** 还没填凭据或缺字段。 */
  ISSUE_SYNC_NOT_CONNECTED: "ISSUE_SYNC_NOT_CONNECTED",
  /** 目标或选项不合法（GitHub 须为 owner/repo、未知字段等）。 */
  ISSUE_SYNC_INVALID_CONFIG: "ISSUE_SYNC_INVALID_CONFIG",
  /** 读写 OS 钥匙串失败。 */
  ISSUE_SYNC_KEYRING_FAILED: "ISSUE_SYNC_KEYRING_FAILED",
  /** 凭据无效或已失效（401）。 */
  ISSUE_SYNC_AUTH_FAILED: "ISSUE_SYNC_AUTH_FAILED",
  /** 凭据权限不足（403）。 */
  ISSUE_SYNC_PERMISSION_MISSING: "ISSUE_SYNC_PERMISSION_MISSING",
  /** 平台限流（可重试，按 Retry-After 退避）。 */
  ISSUE_SYNC_RATE_LIMITED: "ISSUE_SYNC_RATE_LIMITED",
  /** 断网或超时（可重试）。 */
  ISSUE_SYNC_NETWORK: "ISSUE_SYNC_NETWORK",
  /** 外部对象不存在（被删或无权查看）。 */
  ISSUE_SYNC_REMOTE_NOT_FOUND: "ISSUE_SYNC_REMOTE_NOT_FOUND",
  /** 平台返回其它错误（5xx 可重试）。 */
  ISSUE_SYNC_REMOTE_FAILED: "ISSUE_SYNC_REMOTE_FAILED",
  /** 同步地址不符合出网策略。 */
  ISSUE_SYNC_OUTBOUND_DENIED: "ISSUE_SYNC_OUTBOUND_DENIED",
  /** 待办上云：UB 拉回的只读镜像，本机不能改。 */
  ISSUE_SYNC_READ_ONLY: "ISSUE_SYNC_READ_ONLY",
  /** 待办上云：UB 上这条待办已删除。 */
  ISSUE_SYNC_REMOTE_DELETED: "ISSUE_SYNC_REMOTE_DELETED",
  /** Q307：「同步到」不合法（超过一个、系统平台、没连接 / 没启用、不是当前绑定的仓库 / 空间）。 */
  ISSUE_SYNC_ROUTE_INVALID: "ISSUE_SYNC_ROUTE_INVALID",
  /** 待办上云（Q291）：同事派任务还没结束，不能删除；`details.key` 是本机角色 assignee / assigner。 */
  ISSUE_TODO_DELETE_BLOCKED: "ISSUE_TODO_DELETE_BLOCKED",
  /** 待接入记录不存在（外部任务准入）。 */
  ISSUE_INTAKE_NOT_FOUND: "ISSUE_INTAKE_NOT_FOUND",
  /** 这条待接入已经接入或拒绝过；接入过的 `details.key` 是任务 id。 */
  ISSUE_INTAKE_DECIDED: "ISSUE_INTAKE_DECIDED",
  /** 团队指派、同事转发、飞书项目只在团队版提供；飞书跟随 `FEISHU_TEAM_ONLY`（Q160 11-04 起放开）。 */
  ISSUE_INTAKE_TEAM_ONLY: "ISSUE_INTAKE_TEAM_ONLY",
  /** 来源凭据没填（GitHub 令牌在「任务同步」填写）或钥匙串读写失败。 */
  ISSUE_INTAKE_CREDENTIAL_MISSING: "ISSUE_INTAKE_CREDENTIAL_MISSING",
  /** 访问来源失败（网络、权限、地址）。 */
  ISSUE_INTAKE_SOURCE_FAILED: "ISSUE_INTAKE_SOURCE_FAILED",
  /** 回复来源连续失败到上限。 */
  ISSUE_INTAKE_REPLY_FAILED: "ISSUE_INTAKE_REPLY_FAILED",
  /** 同一对话的 Agent 在窗口内新建待办太多（Q98；只经 `/secure/issue` 返回给 Agent）。 */
  ISSUE_INTAKE_RATE_LIMITED: "ISSUE_INTAKE_RATE_LIMITED",
  /** 校验连接的具名问题（Q301）：GitHub 来源开着，但代码托管里没有可用的 github.com 账号，接单回执发不出去。 */
  ISSUE_INTAKE_FORGE_ACCOUNT_MISSING: "ISSUE_INTAKE_FORGE_ACCOUNT_MISSING",
  /** 校验连接的具名问题（Q301）：有 github.com 账号，但探测超时或出错，无法确认可用（不等于没有账号）。 */
  ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED: "ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED",
  /** Q332「提醒此人」：只对外部人员的单有效。 */
  ISSUE_INTAKE_NOT_EXTERNAL: "ISSUE_INTAKE_NOT_EXTERNAL",
  /** Q332「提醒此人」：这条只有 login、没有 GitHub 数字 id，等此人下一条。 */
  ISSUE_INTAKE_ACTOR_ID_MISSING: "ISSUE_INTAKE_ACTOR_ID_MISSING",

  // ---- 回写来源（Q175-D4） ----
  /** 回写发送失败（平台拒绝、没连账号、目标不对；瞬时错误重试到上限）。 */
  ISSUE_WRITEBACK_FAILED: "ISSUE_WRITEBACK_FAILED",
  /** 这个任务没有可回复的来源，或来源第一批不支持回写。 */
  ISSUE_WRITEBACK_UNSUPPORTED: "ISSUE_WRITEBACK_UNSUPPORTED",
  /** 团队专属来源在个人版下回写：延后，切回团队版后自动发出。 */
  ISSUE_WRITEBACK_DEFERRED: "ISSUE_WRITEBACK_DEFERRED",

  // ---- 同事接手（Q175-D6） ----
  /** 「派给同事」与派任务动作的开关关着。 */
  ISSUE_COLLEAGUE_DISABLED: "ISSUE_COLLEAGUE_DISABLED",
  /** 这个任务已有在途的派任务（`details.key` 是 share_uuid），先收回再改。 */
  ISSUE_COLLEAGUE_IN_FLIGHT: "ISSUE_COLLEAGUE_IN_FLIGHT",
  /** 本机没有这条派任务，或这条转发不是派任务。 */
  ISSUE_COLLEAGUE_TASK_NOT_FOUND: "ISSUE_COLLEAGUE_TASK_NOT_FOUND",
  /** 当前状态或本机角色不允许这个派任务动作。 */
  ISSUE_COLLEAGUE_TRANSITION: "ISSUE_COLLEAGUE_TRANSITION",
  /** 收回时派任务已经完成（approved）：不能收回，本机不改。 */
  ISSUE_COLLEAGUE_ALREADY_DONE: "ISSUE_COLLEAGUE_ALREADY_DONE",
} as const;
