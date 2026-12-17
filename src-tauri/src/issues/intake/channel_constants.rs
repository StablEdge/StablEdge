//! 飞书派任务走远端控制渠道（Q118）时的常量：认领前缀、链接与线程格式、回执文案、去重键、补拉节奏。

/// 不在任务群里的会话（私聊、普通群），消息以这些前缀开头才算派任务；两个都认。
pub const TASK_PREFIXES: &[&str] = &["派任务", "/task"];

/// 链接 `feishu:<chat>/<message>` 与外部线程 `feishu:<chat>/<root 或 message>`；回复时从链接里读回群。
pub const CHANNEL_LINK_PREFIX: &str = "feishu:";
pub const CHANNEL_ID_SEPARATOR: &str = "/";

/// 认领并入列后在原消息下回的一句（对面是同事，不随本机界面语言变化，与拒绝文案同口径）。
pub const RECEIPT_TEXT: &str = "[StablEdge] 已收到，进入待接受，处理后会在这里回复。";

/// 出站去重键：`sha256(trigger_id + ":" + effect_kind)` 的十六进制，截到飞书 uuid 的上限。
/// 只由触发和副作用种类决定，所以两台设备、每次重试算出的都一样，飞书一小时内只放行一次。
pub const DEDUPE_KEY_SEPARATOR: &str = ":";
pub const DEDUPE_KEY_MAX_CHARS: usize = 50;
pub const EFFECT_KIND_RECEIPT: &str = "receipt";
pub const EFFECT_KIND_REJECT_NOTICE: &str = "reject_notice";
/// 回写来源（Q175-D4）：验收通过后的完成回写、接入后经回复队列发的接入回执（飞书之外的来源）。
pub const EFFECT_KIND_COMPLETION_WRITEBACK: &str = "completion_writeback";
pub const EFFECT_KIND_INTAKE_RECEIPT: &str = "intake_receipt";

/// 经渠道回复时发送通道暂不可用（未选飞书账号、账号停用、连接器没连上、会话没放行）：这么久后再看，
/// 不计失败次数。取轮询间隔，恢复后下一轮就能发出。
pub const CHANNEL_REPLY_DEFER_MS: i64 = 60_000;

/// 补拉节奏（§9-3）：连上时补一次，之后每隔这么久对勾选的任务群逐个串行补一轮。长连接是集群
/// 模式，事件随机推给某一台设备，靠每台设备各自周期补拉拿到全量，重复由触发 id 去重。
pub const BACKFILL_INTERVAL_MS: i64 = 60_000;
/// 调度循环看一眼连接状态的间隔：用来发现「刚连上」并立即补一次。
pub const BACKFILL_WATCH_MS: u64 = 5_000;
/// 同一轮里群与群之间的间隔，避免一连串请求撞上飞书的频控。
pub const BACKFILL_CHAT_GAP_MS: u64 = 1_000;
/// 一次补拉最多翻几页（不超过协议上限 `CHANNEL_BACKFILL_MAX_PAGES_LIMIT`）。
pub const BACKFILL_MAX_PAGES: i64 = 10;
/// 等结果帧的上限：十页、每页带附件下载，留足余量。
pub const BACKFILL_RESULT_TIMEOUT_MS: u64 = 180_000;
/// 结果带 `truncated=true` 时立即再拉，同一个群一轮里最多连拉这么多次。
pub const BACKFILL_MAX_ROUNDS_PER_CHAT: usize = 5;
/// 被限流（230020 / 429，连接器归为 retryable）后按次数退避，期间不补拉、不推进游标。
pub const BACKFILL_RATE_LIMIT_BACKOFF_MS: &[i64] = &[60_000, 120_000, 300_000, 600_000];
/// 补拉请求 id 前缀与会话类型。
pub const BACKFILL_REQUEST_PREFIX: &str = "intake-bf:";
pub const BACKFILL_PEER_TYPE_GROUP: &str = "group";
/// 连接器的补拉错误码（与 python `lark_constants` 一致）：没授予 `im:message.group_msg` 时关闭补拉。
pub const BACKFILL_SCOPE_MISSING: &str = "CHANNEL_PROVIDER_LARK_BACKFILL_SCOPE_MISSING";
/// 补拉时机器人不在群里（230002）：校验里归到 `ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT`。
pub const BACKFILL_BOT_NOT_IN_CHAT: &str = "CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT";
/// 发补拉时的连接级错误：连接器没在跑、远端控制整体关闭、等结果帧超时。遇到即停掉这一整轮，
/// 剩下的群下一轮再补。其余错误（放行拒绝 `CHANNEL_INBOUND_DENIED`、账号停用
/// `CHANNEL_ACCOUNT_DISABLED`、请求不合形状等）只关乎这个群或这个账号：记进该群的
/// `chat_errors`，继续补下一个群，免得排在前面的一个群永久挡住后面所有群。
pub const BACKFILL_ROUND_STOP_CODES: &[&str] = &[
    crate::channel::backfill::CHANNEL_CONNECTOR_UNAVAILABLE,
    crate::channel::backfill::CHANNEL_BACKFILL_TIMEOUT,
    crate::channel::backfill::CHANNEL_DISABLED,
];
/// 补拉要的飞书权限，缺了在校验结果的 `missing_scopes` 里列出。
pub const SCOPE_GROUP_MSG: &str = "im:message.group_msg";
