//! 任务域的错误码与授权重校的原因码。前端按错误码给提示，审计按原因码记录。

pub const ISSUE_STORE_FAILED: &str = "ISSUE_STORE_FAILED";
pub const ISSUE_INVALID_INPUT: &str = "ISSUE_INVALID_INPUT";
pub const ISSUE_TEXT_TOO_LONG: &str = "ISSUE_TEXT_TOO_LONG";
pub const ISSUE_NOT_FOUND: &str = "ISSUE_NOT_FOUND";
pub const ISSUE_STATE: &str = "ISSUE_STATE";
pub const ISSUE_NOT_ASSIGNED: &str = "ISSUE_NOT_ASSIGNED";
pub const ISSUE_REVIEWER_IS_ASSIGNEE: &str = "ISSUE_REVIEWER_IS_ASSIGNEE";
pub const ISSUE_STOPPED: &str = "ISSUE_STOPPED";
pub const ISSUE_RESUME_EXPIRED: &str = "ISSUE_RESUME_EXPIRED";
pub const ISSUE_ACTOR_NOT_SELF: &str = "ISSUE_ACTOR_NOT_SELF";
pub const ISSUE_TIER_NOT_GRANTABLE: &str = "ISSUE_TIER_NOT_GRANTABLE";
pub const ISSUE_MANDATE_DENIED: &str = "ISSUE_MANDATE_DENIED";
pub const ISSUE_CLAIM_STALE: &str = "ISSUE_CLAIM_STALE";
/// 同一条系统提醒已经转过任务；`details.key` 是已有任务的 id。
pub const ISSUE_ALREADY_CONVERTED: &str = "ISSUE_ALREADY_CONVERTED";
/// 本人开始做 / 停下（Q322）：负责人不是本人（Agent 负责或带着执行会话），本人不能点开始。
pub const ISSUE_NOT_SELF_OWNED: &str = "ISSUE_NOT_SELF_OWNED";

/// 外部任务准入（41-3）。
pub const ISSUE_INTAKE_NOT_FOUND: &str = "ISSUE_INTAKE_NOT_FOUND";
/// 这条待接入已经接入或拒绝过；`details.key` 是接入后任务的 id（有的话）。
pub const ISSUE_INTAKE_DECIDED: &str = "ISSUE_INTAKE_DECIDED";
/// 个人版没有这个来源（团队指派、同事转发、飞书项目只在团队版；飞书跟随 `FEISHU_TEAM_ONLY`，
/// Q160 11-04 起放开）。
pub const ISSUE_INTAKE_TEAM_ONLY: &str = "ISSUE_INTAKE_TEAM_ONLY";
/// 来源凭据没填或 Keyring 读不到。
pub const ISSUE_INTAKE_CREDENTIAL_MISSING: &str = "ISSUE_INTAKE_CREDENTIAL_MISSING";
/// 来源接口调用失败（网络、限流、权限）；可重试。
pub const ISSUE_INTAKE_SOURCE_FAILED: &str = "ISSUE_INTAKE_SOURCE_FAILED";
/// 回复来源连续失败到上限，等本人重试。
pub const ISSUE_INTAKE_REPLY_FAILED: &str = "ISSUE_INTAKE_REPLY_FAILED";
/// 未选择飞书账号（设置里 `feishu.account_id` 为空）：连接校验报这个问题，回复延后、不计失败次数。
/// 码名沿用已发布的字面值。
pub const ISSUE_INTAKE_FEISHU_NOT_MIGRATED: &str = "ISSUE_INTAKE_FEISHU_NOT_MIGRATED";
/// 选定的远端控制飞书账号不存在、被停用，或远端控制整体关闭：回复延后，不计失败次数。
pub const ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE: &str =
    "ISSUE_INTAKE_CHANNEL_ACCOUNT_UNAVAILABLE";
/// 远端控制的连接器没在运行（未启动、掉线重试中）：回复延后，不计失败次数。
pub const ISSUE_INTAKE_CHANNEL_NOT_CONNECTED: &str = "ISSUE_INTAKE_CHANNEL_NOT_CONNECTED";
/// 连接器在运行但报了降级（如取不到机器人身份 BOT_INFO_FAILED）；`target` 是连接器的错误码。
pub const ISSUE_INTAKE_CHANNEL_DEGRADED: &str = "ISSUE_INTAKE_CHANNEL_DEGRADED";
/// 勾选的任务群不在远端控制的放行名单里（没放行或已撤销）；`target` 是群 id。
pub const ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED: &str = "ISSUE_INTAKE_CHANNEL_PEER_NOT_ALLOWED";
/// 飞书回 230002：机器人不在这个群里（常见于换了一个飞书应用后）。
pub const ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT: &str = "ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT";
/// 没授予 `im:message.group_msg`，离线补拉已关闭：关机期间的 @ 不会补回。
pub const ISSUE_INTAKE_BACKFILL_SCOPE_MISSING: &str = "ISSUE_INTAKE_BACKFILL_SCOPE_MISSING";
/// 某个任务群最近一次补拉失败；`target` 是群 id，`detail` 是渠道或连接器的错误码。
pub const ISSUE_INTAKE_BACKFILL_FAILED: &str = "ISSUE_INTAKE_BACKFILL_FAILED";
/// 同一对话的 Agent 在限速窗口内新建的待办已到上限（Q98）。
pub const ISSUE_INTAKE_RATE_LIMITED: &str = "ISSUE_INTAKE_RATE_LIMITED";
/// GitHub 来源开着，但「设置 › 接入 › 代码托管」里没有可用的 github.com 账号（没连、或令牌已失效）：
/// 接单回执会发不出去。只由 `issue_intake_check` 作为具名问题报出，不阻止保存；`detail` 是 forge 错误码。
pub const ISSUE_INTAKE_FORGE_ACCOUNT_MISSING: &str = "ISSUE_INTAKE_FORGE_ACCOUNT_MISSING";
/// 有 github.com 账号，但探测超时或网络 / 平台出错，无法确认账号可用（不等于没有账号）；`detail` 是 forge 错误码。
pub const ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED: &str = "ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED";
/// 「提醒此人」（Q332）只对外部人员的单（`actor_trust = external`）有效；内部人员的单本来就提醒。
pub const ISSUE_INTAKE_NOT_EXTERNAL: &str = "ISSUE_INTAKE_NOT_EXTERNAL";
/// 「提醒此人」（Q332）：这条单只记了发起人的 login、没有 GitHub 数字 id，名单按 id 匹配，加不进去；
/// 等此人下一条带 id 的单再加。
pub const ISSUE_INTAKE_ACTOR_ID_MISSING: &str = "ISSUE_INTAKE_ACTOR_ID_MISSING";
/// 回写来源（Q175-D4）没发出去：平台拒绝（401/403/404/422）、目标格式不对、账号没连上等，
/// 以及瞬时错误重试到上限。任务状态不受影响，本人可重试或复制内容自己发。
pub const ISSUE_WRITEBACK_FAILED: &str = "ISSUE_WRITEBACK_FAILED";
/// 宿主共用取 GitHub 凭据（`issues::forge_credential`）拿不到可用令牌：代码托管里没有 github.com 的
/// 账号，或账号的令牌缺失（任务同步里旧的 GitHub 令牌不算，Q-159）。回写时包在
/// `ISSUE_WRITEBACK_FAILED` 里。
pub const ISSUE_GITHUB_CREDENTIAL_MISSING: &str = "ISSUE_GITHUB_CREDENTIAL_MISSING";
/// 这个来源暂时不支持回复，或这条任务没有可回复的来源（手动建的任务）。
pub const ISSUE_WRITEBACK_UNSUPPORTED: &str = "ISSUE_WRITEBACK_UNSUPPORTED";
/// 发送通道暂不可用（个人版没有这个来源、会话租约过期）：延后，不计失败次数。
pub const ISSUE_WRITEBACK_DEFERRED: &str = "ISSUE_WRITEBACK_DEFERRED";

/// Gateway 拦越档动作时 fail-closed 的拒绝码：归属查不清或任务库读不了，一律按默认档
/// （只到本地提交）处理，拒绝推送 / 开 PR / 合并。每种原因一个码。
pub const ISSUE_GATE_THREAD_UNKNOWN: &str = "ISSUE_GATE_THREAD_UNKNOWN";
pub const ISSUE_GATE_PARENT_MISSING: &str = "ISSUE_GATE_PARENT_MISSING";
pub const ISSUE_GATE_CHAIN_INVALID: &str = "ISSUE_GATE_CHAIN_INVALID";
pub const ISSUE_GATE_LOOKUP_FAILED: &str = "ISSUE_GATE_LOOKUP_FAILED";
pub const ISSUE_GATE_STORE_UNREADABLE: &str = "ISSUE_GATE_STORE_UNREADABLE";
/// 任务库被别的写事务占着，判定短等待加退避（`issues::gate_read`）后仍拿不到读锁：按查不清
/// fail-closed，与「读不了」分开报，稍后重试即可。执行封顶的拒绝码仍是 `ISSUE_EXEC_CAP_DENIED`，
/// 本码放在 exec-gate 回包的 `reason`；sidecar 侧常量 `app.issues_gate.transport_constants` 取值一致。
pub const ISSUE_GATE_STORE_BUSY: &str = "ISSUE_GATE_STORE_BUSY";
/// 受任务约束的会话要开常驻终端或向终端写入：常驻终端里的命令不再逐条分档，一律拒绝。
/// 详情里带 `persistent` / `write` 区分动作；不转「等我审」。
pub const ISSUE_TERMINAL_DENIED: &str = "ISSUE_TERMINAL_DENIED";
/// 受任务约束的会话要用间接执行脚本 / 代码的 Agent 工具（任务图建图与运行、Skill 脚本、
/// 插件 Worker）：这些路径不经 shell 分档，一律拒绝。详情里带动作类别；不转「等我审」。
/// sidecar 侧常量 `app.issues_gate.constants.ISSUE_INDIRECT_EXEC_DENIED` 取值一致。
pub const ISSUE_INDIRECT_EXEC_DENIED: &str = "ISSUE_INDIRECT_EXEC_DENIED";
/// 受任务约束的会话要做浏览器写动作（点击、输入、执行 JS、登录、填生成的密码）：页面上的写动作
/// 可能就是对外发送，宿主分不出来，一律拒绝。详情里带动作名；不转「等我审」（Q136-C9 P2）。
pub const ISSUE_BROWSER_WRITE_DENIED: &str = "ISSUE_BROWSER_WRITE_DENIED";
/// 外部任务的会话执行封顶为 `no_exec`（Q315）：本机执行命令、终端、脚本、浏览器、联网读取、插件、
/// MCP、代码节点一律拒绝；查不清（任务库打不开、归属链断）也按此拒绝。详情里带类别；本人在任务
/// 详情页「放开」后封顶变 `local_edit`。sidecar 侧常量 `app.issues_gate.constants` 取值一致。
pub const ISSUE_EXEC_CAP_DENIED: &str = "ISSUE_EXEC_CAP_DENIED";
/// 外部任务会话（Q315，任何封顶，含已放开与查不清）调 Agent 的密钥环境变量工具（`/secure/secret-env/list`，
/// request / delete 先经它）：一律拒绝。放开的是执行能力，不交出密钥；命令也不注入任何 secret_env。
pub const ISSUE_SECRET_ENV_DENIED: &str = "ISSUE_SECRET_ENV_DENIED";

/// 同事接手（Q175-D6）开关关着：派给同事与派任务的各项动作不可用；改回自己、改给 Agent 不受影响。
pub const ISSUE_COLLEAGUE_DISABLED: &str = "ISSUE_COLLEAGUE_DISABLED";
/// 还有在途的派任务（未到终态）：改派、再派前先取消；`details.key` 是那条 share_uuid。
pub const ISSUE_COLLEAGUE_IN_FLIGHT: &str = "ISSUE_COLLEAGUE_IN_FLIGHT";
/// 本机没有这条派任务的映射（`issue_colleague_task` 里查不到 share_uuid）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_COLLEAGUE_TASK_NOT_FOUND: &str = "ISSUE_COLLEAGUE_TASK_NOT_FOUND";
/// 宿主按迁移表先拦：这一步不允许（谁做、从哪个状态到哪个状态），或缺原因 / 说明。
pub const ISSUE_COLLEAGUE_TRANSITION: &str = "ISSUE_COLLEAGUE_TRANSITION";
/// 收回（Q274）时派任务已经完成（`approved`）：不能收回，本机映射与负责人保持不变。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_COLLEAGUE_ALREADY_DONE: &str = "ISSUE_COLLEAGUE_ALREADY_DONE";

/// Agent 待办工具（同事三线接口 v1 §4.2，`/secure/issue/inbox`）。`item_key` 不在本人当前的
/// 「待接受」里（已处理、已撤回、写错）；重新 `list_inbox` 再取。
pub const ISSUE_ITEM_NOT_FOUND: &str = "ISSUE_ITEM_NOT_FOUND";
/// 这条已经自动接收（`state = auto_accepted`），不用再接受或拒绝；`details.key` 是建成的任务 id。
pub const ISSUE_ITEM_NOT_PENDING: &str = "ISSUE_ITEM_NOT_PENDING";
/// 这种条目不能由 Agent 做这个动作（如被拒回到我手上的任务不能「拒绝」），去待办页处理。
pub const ISSUE_ITEM_UNSUPPORTED: &str = "ISSUE_ITEM_UNSUPPORTED";
/// `issue_id` 不在本人「等我验收」的列表里，不能批准或打回。
pub const ISSUE_REVIEW_NOT_PENDING: &str = "ISSUE_REVIEW_NOT_PENDING";
/// 外部任务的会话不能读本人的待办列表与待办计数（`/secure/issue/inbox/summary`），也不能查人
/// （`/secure/issue/person/lookup`）：不让外部正文借 Agent 看到别的任务或通讯录。查不清也按外部拒绝。
pub const ISSUE_AGENT_INBOX_DENIED: &str = "ISSUE_AGENT_INBOX_DENIED";
/// 查人（0.4.7 P7，`issue action=lookup_person`）：这个来源没有查人能力，或它的 CLI / MCP 适配器
/// 还没落地；表里没有的来源也回这个码。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_PERSON_LOOKUP_UNSUPPORTED: &str = "ISSUE_PERSON_LOOKUP_UNSUPPORTED";

/// 双向同步（41-4）。冲突：保存时基准版本对不上（本机）或外部镜像字段被改过（外部，本机为准）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_CONFLICT: &str = "ISSUE_SYNC_CONFLICT";
/// 当前版本不提供这个平台（个人版只有 GitHub）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_UNAVAILABLE: &str = "ISSUE_SYNC_UNAVAILABLE";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_NOT_CONNECTED: &str = "ISSUE_SYNC_NOT_CONNECTED";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_INVALID_CONFIG: &str = "ISSUE_SYNC_INVALID_CONFIG";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_KEYRING_FAILED: &str = "ISSUE_SYNC_KEYRING_FAILED";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_AUTH_FAILED: &str = "ISSUE_SYNC_AUTH_FAILED";
pub const ISSUE_SYNC_PERMISSION_MISSING: &str = "ISSUE_SYNC_PERMISSION_MISSING";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_RATE_LIMITED: &str = "ISSUE_SYNC_RATE_LIMITED";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_NETWORK: &str = "ISSUE_SYNC_NETWORK";
pub const ISSUE_SYNC_REMOTE_NOT_FOUND: &str = "ISSUE_SYNC_REMOTE_NOT_FOUND";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_REMOTE_FAILED: &str = "ISSUE_SYNC_REMOTE_FAILED";
/// 出站地址不过 Security Gateway 的出网策略（非 https、带账号、内网地址）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_OUTBOUND_DENIED: &str = "ISSUE_SYNC_OUTBOUND_DENIED";
/// 待办上云（Q242）：这条任务是 UB 拉回的只读镜像（钩子行整行只读、只能改私密；别的设备
/// 执行的任务执行区只读），本机不能改。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_READ_ONLY: &str = "ISSUE_SYNC_READ_ONLY";
/// 待办上云（Q242）：UB 上这条待办已删除（6214），写回被拒；本机已按墓碑处理。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_REMOTE_DELETED: &str = "ISSUE_SYNC_REMOTE_DELETED";
/// 任务同步路由（Q307）不合法：平台没连接 / 没启用、仓库或空间不是当前绑定的、选了系统平台、
/// 超过条数上限，或 Agent 的 `sync_to` 格式不对。新建、改平台、Agent 新建三处共用一个校验。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_ROUTE_INVALID: &str = "ISSUE_SYNC_ROUTE_INVALID";
/// 待办上云（Q291）：同事派任务还没结束，不能删除；`key` 是本机角色（`assignee` 先交回或拒绝，
/// `assigner` 先收回）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_TODO_DELETE_BLOCKED: &str = "ISSUE_TODO_DELETE_BLOCKED";
/// 待办来源回填（0.4.7 P10）：UB 判这条的来源取值不合格（6203）。记一次错误码、不重试；只进日志。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_ORIGIN_INVALID: &str = "ISSUE_SYNC_ORIGIN_INVALID";
/// 待办来源回填（0.4.7 P10）：UB 没有回填接口（404 / 4203，自部署老 UB），按服务器 + 账号停下；只进日志。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_ORIGIN_UNSUPPORTED: &str = "ISSUE_SYNC_ORIGIN_UNSUPPORTED";
/// 外部平台的月度 / 套餐额度用完（0.4.7 P4，规格 `errors.quota_exhausted`）：不重试，等额度恢复。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_SYNC_QUOTA_EXHAUSTED: &str = "ISSUE_SYNC_QUOTA_EXHAUSTED";

/// 外部任务平台的 CLI 来源（0.4.7 P4，`issues::platform::cli_*`）。规格文件没加载上（格式或校验不过）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_SPEC_INVALID: &str = "ISSUE_EXT_SPEC_INVALID";
/// 目录 CLI 没装、没登记、被停用，或 npm 入口要用的内置 node 不在。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_CLI_UNAVAILABLE: &str = "ISSUE_EXT_CLI_UNAVAILABLE";
/// 本机 CLI 的版本不在目录或规格声明的支持范围里。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_CLI_VERSION_UNSUPPORTED: &str = "ISSUE_EXT_CLI_VERSION_UNSUPPORTED";
/// 填进命令参数的值不合格（以 `-` 开头、超长、含非法字符、缺值）或幂等键不合格；没有起进程。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_CLI_ARG_REJECTED: &str = "ISSUE_EXT_CLI_ARG_REJECTED";
/// CLI 失败但规格的错误表里没有这个码，或输出看不懂；不重试。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_CLI_FAILED: &str = "ISSUE_EXT_CLI_FAILED";
/// CLI 输出超过上限（stdout 4 MiB / stderr 64 KiB），整次按失败处理。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_CLI_OUTPUT_TOO_LARGE: &str = "ISSUE_EXT_CLI_OUTPUT_TOO_LARGE";
/// 规格里没声明这个动作（如某平台没有重开命令）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_ACTION_UNSUPPORTED: &str = "ISSUE_EXT_ACTION_UNSUPPORTED";
/// 外部写动作发出后回读确认不了（平台上还不是目标状态）：按出站队列退避重试，次数用完进同步冲突（0.4.7 P5）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_WRITE_UNCONFIRMED: &str = "ISSUE_EXT_WRITE_UNCONFIRMED";
/// 外部条目存下的定位字段不能用（缺键、值不合格、JSON 坏了），写动作与回读跳过；不重试（0.4.7 P5）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const ISSUE_EXT_LOCATOR_INVALID: &str = "ISSUE_EXT_LOCATOR_INVALID";
/// 外部操作审计与 Agent 上下文上传（0.4.7 P11）的错误码，见该子模块。
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use super::ext_audit_codes::*;
/// 外部审批同意 / 拒绝（0.4.7 P6）的错误码，见该子模块。
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use super::ext_decide_codes::*;

/// 授权重校不通过的原因。审计里存 [`ReasonCode::as_str`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ReasonCode {
    /// 没有授权记录。
    NoMandate,
    /// 授权已被本人停止撤回或重校失败吊销。
    Revoked,
    /// 授权签发时的策略版本与当前策略不同。
    PolicyChanged,
    /// 当前策略已不允许这个发起人拿到这么高的档位。
    ExceedsPolicy,
    /// 动作所需档位高于授权上限。
    TierExceeded,
    /// 推断来的授权不够强，不能做越档动作。
    InferredTooWeak,
    /// 这一档永远不能授予（改生产）。
    NeverGrantable,
}

impl ReasonCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ReasonCode::NoMandate => "no_mandate",
            ReasonCode::Revoked => "revoked",
            ReasonCode::PolicyChanged => "policy_changed",
            ReasonCode::ExceedsPolicy => "exceeds_policy",
            ReasonCode::TierExceeded => "tier_exceeded",
            ReasonCode::InferredTooWeak => "inferred_too_weak",
            ReasonCode::NeverGrantable => "never_grantable",
        }
    }

    /// 授权本身已经不成立（不是单纯档位不够），重校失败时据此吊销。
    pub fn invalidates_mandate(self) -> bool {
        matches!(self, ReasonCode::PolicyChanged | ReasonCode::ExceedsPolicy)
    }
}

/// 校验或存取失败：`code` 取上面的常量，`message` 给日志与兜底提示。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssueError {
    pub code: &'static str,
    pub message: String,
    /// 前端要用的结构化附带值（如重复转换时已有任务的 id），经 `details.key` 返回。
    pub key: Option<String>,
}

impl IssueError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            key: None,
        }
    }

    pub fn with_key(mut self, key: impl Into<String>) -> Self {
        self.key = Some(key.into());
        self
    }
}

impl std::fmt::Display for IssueError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl From<rusqlite::Error> for IssueError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(ISSUE_STORE_FAILED, format!("读写任务库失败：{error}"))
    }
}

pub type IssueResult<T> = Result<T, IssueError>;
