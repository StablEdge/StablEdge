//! 身份标识的写法。前端 `src/features/connect-hub/` 按同样的前缀拼 IM 渠道账号的标识。

/// 代码托管账号：`forge:<账号键>`。
pub const IDENTITY_FORGE_PREFIX: &str = "forge:";
/// 任务同步里单独存的凭据：`sync:<平台>`（飞书项目插件凭据）。任务同步只在团队版。
#[cfg(not(feature = "me"))]
pub const IDENTITY_SYNC_PREFIX: &str = "sync:";
/// 飞书渠道账号：`channel:lark:<账号>`。账号在远端控制里，宿主这边只在「派任务进来」的
/// 飞书接收里引用它。
pub const IDENTITY_LARK_CHANNEL_PREFIX: &str = "channel:lark:";
