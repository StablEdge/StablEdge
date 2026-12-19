mod call_temp;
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

pub use call_temp::CallTempHome;
pub use error::SkillScriptError;
pub use service::SkillScriptService;
pub use types::{
    BuiltinGrantRequest, BuiltinGrantResponse, BuiltinRevokeRequest, BuiltinRevokeResponse,
    ScriptWorkspace, SealedScriptExecuteRequest, SkillScriptExecuteRequest,
    SkillScriptExecuteResponse,
};

// Linux 上长驻 Worker 的临时目录：和脚本调用的临时目录在同一个 `sandbox-tmp` 下，用同一套建、锁、清、删
// （`call_temp/worker.rs`），调用方是 `security/sandbox/linux_worker.rs`。
#[cfg(target_os = "linux")]
pub(crate) use call_temp::{WorkerTemp, WorkerTempUnavailable};

// Linux 上 sidecar、渠道连接器的解包目录：另一个基目录（`unpack-tmp`），同一套建、锁、清、删
// （`call_temp/unpack.rs`），调用方是 `sidecar/unpack_tmp.rs`。
#[cfg(target_os = "linux")]
pub(crate) use call_temp::unpack::{sweep_leftovers as sweep_unpack_leftovers, UnpackTemp};
