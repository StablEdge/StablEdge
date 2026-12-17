//! 问题表错误码，登记见 `docs/error-codes.md` §15。

/// 问题不存在（已随主对话删除，或 id 不对）。
pub const QUESTION_NOT_FOUND: &str = "QUESTION_NOT_FOUND";
/// 不允许在这里记问题：对话不存在、是隐藏对话，或不是带从对话的主对话。
pub const QUESTION_NOT_PERMITTED: &str = "QUESTION_NOT_PERMITTED";
/// 状态已在别处变化：版本对不上、已送达或已作废。
pub const QUESTION_STATE_CONFLICT: &str = "QUESTION_STATE_CONFLICT";
/// 正文、选项、摘录、回答或作废原因不合规（为空、超长、选项不在列表里）。
pub const QUESTION_BODY_INVALID: &str = "QUESTION_BODY_INVALID";
/// 主对话待答问题已满 [`super::constants::QUESTION_PENDING_MAX`]。
pub const QUESTION_PENDING_LIMIT: &str = "QUESTION_PENDING_LIMIT";
/// 调用对话不在适用范围：既不在主从结构里，也没收到过 peer 来信（`/secure/question/*`）。
pub const QUESTION_NOT_ELIGIBLE: &str = "QUESTION_NOT_ELIGIBLE";
/// 本组待答问题已满 [`super::constants::QUESTION_GROUP_OPEN_MAX`]，先处理已有问题。
pub const QUESTION_GROUP_OPEN_LIMIT: &str = "QUESTION_GROUP_OPEN_LIMIT";
/// 本轮提问已满 [`super::constants::QUESTION_TURN_ASK_MAX`]，先处理已有问题。
pub const QUESTION_TURN_LIMIT: &str = "QUESTION_TURN_LIMIT";
/// 提问卡（带 `via_card_id`）入表遇到时不算失败的拒绝：卡照常弹、只是不进表（`recorded: false`）。
/// 用户 11-22 定提问卡入表不过组内 / 本轮限流，实际只会遇到总上限；另两个保留作兼容。
pub const CARD_SOFT_LIMIT_CODES: [&str; 3] = [
    QUESTION_PENDING_LIMIT,
    QUESTION_GROUP_OPEN_LIMIT,
    QUESTION_TURN_LIMIT,
];
/// 只能关闭调用对话自己的 Agent 提的问题。
pub const QUESTION_NOT_OWNER: &str = "QUESTION_NOT_OWNER";
/// 网关参数不合法：缺调用对话、`status` 不在取值里、缺 `id` / `via_card_id`。
pub const QUESTION_ARGUMENT_INVALID: &str = "QUESTION_ARGUMENT_INVALID";
/// 网关 401：sidecar token 不匹配（`/secure/question/*`）。
pub const QUESTION_SCOPE_DENIED: &str = "QUESTION_SCOPE_DENIED";
/// 读写 user.db 失败（可重试）。
pub const QUESTION_STORE_FAILED: &str = "QUESTION_STORE_FAILED";
/// 对话卡片的只读镜像（`card_kind` 非空或 `agent_confirm`）：不能在面板里回答、作废或关闭，
/// 只能回对话里的卡片上处理。
pub const QUESTION_READ_ONLY: &str = "QUESTION_READ_ONLY";
/// 批量作答的入参不合规（0 条、超过 `QUESTION_BATCH_MAX`、id 重复）：整批拒绝，一条不写。
pub const QUESTION_BATCH_INVALID: &str = "QUESTION_BATCH_INVALID";
