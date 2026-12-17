mod error;
/// 时间预算契约（脚本上限、快照准备预算），由 `protocol/skill-script-v1` 生成，Sidecar 共用同一份。
pub(crate) mod generated_contract;
mod grants;
mod prepare;
pub(crate) mod runtime;
mod script_path;
// sealed 企业 Skill 脚本：解密运行与防重放，只属于团队版。
#[cfg(not(feature = "me"))]
mod sealed;
mod service;
pub(crate) mod snapshot_cache;
mod types;
mod validation;

pub use error::SkillScriptError;
pub use service::SkillScriptService;
pub use types::{
    BuiltinGrantRequest, BuiltinGrantResponse, BuiltinRevokeRequest, BuiltinRevokeResponse,
    ScriptWorkspace, SealedScriptExecuteRequest, SkillScriptExecuteRequest,
    SkillScriptExecuteResponse,
};
