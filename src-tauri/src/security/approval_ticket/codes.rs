//! Agent 发起安装的宿主审批核验错误码（`/secure/skills/install/*` 出码）。
//!
//! 只在本文件声明；`docs/error-codes.md` 同步登记。sidecar 收到后原样回给模型，不重试。

/// 需要用户审批，但请求没有带审批编号，或宿主没有这条审批记录（从未登记、已切账号、已过期清理）。
pub const SKILL_INSTALL_APPROVAL_MISSING: &str = "SKILL_INSTALL_APPROVAL_MISSING";
/// 审批编号格式不对：不是 `{对话}:{工具}:{调用}`，或工具段与本次安装类型不符。
pub const SKILL_INSTALL_APPROVAL_INVALID: &str = "SKILL_INSTALL_APPROVAL_INVALID";
/// 登记请求的 approval_id / thread_id / preview_token 有空项（trim 后为空也算），网关回 400。
pub const SKILL_INSTALL_APPROVAL_FIELD_REQUIRED: &str = "SKILL_INSTALL_APPROVAL_FIELD_REQUIRED";
/// 审批编号的对话段既不是登记的 thread_id，也不是它的子代理作用域（`subagent-{thread}:…`）。
pub const SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH: &str = "SKILL_INSTALL_APPROVAL_SCOPE_MISMATCH";
/// 同一审批编号重复登记。
pub const SKILL_INSTALL_APPROVAL_DUPLICATE: &str = "SKILL_INSTALL_APPROVAL_DUPLICATE";
/// 用户还没有在确认卡上作答（或卡片已超时未答）。
pub const SKILL_INSTALL_APPROVAL_PENDING: &str = "SKILL_INSTALL_APPROVAL_PENDING";
/// 用户已拒绝这次安装。
pub const SKILL_INSTALL_APPROVAL_DENIED: &str = "SKILL_INSTALL_APPROVAL_DENIED";
/// 审批记录已经用过一次（一次性核销），或已作答后再次作答。
pub const SKILL_INSTALL_APPROVAL_REPLAYED: &str = "SKILL_INSTALL_APPROVAL_REPLAYED";
/// 审批记录已过期（与预览同一有效期）。
pub const SKILL_INSTALL_APPROVAL_EXPIRED: &str = "SKILL_INSTALL_APPROVAL_EXPIRED";
/// 提交请求的对话与审批登记时的对话不一致。
pub const SKILL_INSTALL_APPROVAL_THREAD_MISMATCH: &str = "SKILL_INSTALL_APPROVAL_THREAD_MISMATCH";
/// 提交请求的预览令牌与审批登记时的不一致。
pub const SKILL_INSTALL_APPROVAL_TOKEN_MISMATCH: &str = "SKILL_INSTALL_APPROVAL_TOKEN_MISMATCH";
/// 提交的候选（单个 id + 哈希，或批量 id 集合）与用户审批时看到的不一致。
pub const SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH: &str =
    "SKILL_INSTALL_APPROVAL_CANDIDATES_MISMATCH";
/// 登记审批时宿主找不到对应预览，或候选 / 哈希与预览不符。
pub const SKILL_INSTALL_APPROVAL_PREVIEW_MISSING: &str = "SKILL_INSTALL_APPROVAL_PREVIEW_MISSING";
