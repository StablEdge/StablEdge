use crate::security::sandbox::ProtectedRoots;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// 脚本的唯一可写根，连同沙箱要它避开的受保护目录；路由按对话解析后交给服务层。
#[derive(Debug, Clone)]
pub struct ScriptWorkspace {
    pub root: PathBuf,
    pub protected: ProtectedRoots,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkillScriptExecuteRequest {
    pub thread_id: String,
    pub tool_call_id: String,
    pub skill_name: String,
    pub expected_dir_hash: String,
    pub path: String,
    #[serde(default)]
    pub argv: Vec<String>,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
    #[serde(default)]
    pub network_hosts: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillScriptExecuteResponse {
    pub status: String,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub truncated: bool,
    /// sealed 路径：同一 `tool_call_id` 重放时为 `true`，表示脚本没有再次执行。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub replayed: bool,
}

/// sealed 企业 Skill 的 `run_script`（api/12 §5）。没有 `network_hosts`：联网声明只来自
/// 本地表里的 `public_meta.local_tools`，模型参数不参与；声明只决定拿不到 WFP lease 时报错还是断网跑。
#[cfg_attr(feature = "me", allow(dead_code))]
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SealedScriptExecuteRequest {
    pub thread_id: String,
    pub tool_call_id: String,
    pub skill_uuid: String,
    pub version_uuid: String,
    pub path: String,
    #[serde(default)]
    pub argv: Vec<String>,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuiltinGrantRequest {
    pub thread_id: String,
    pub skill_name: String,
    pub expected_dir_hash: String,
    pub source_path: String,
}

#[derive(Debug, Serialize)]
pub struct BuiltinGrantResponse {
    pub granted: bool,
    pub expires_in_seconds: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuiltinRevokeRequest {
    pub thread_id: String,
    pub skill_name: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BuiltinRevokeResponse {
    pub revoked: usize,
}

fn default_timeout() -> u64 {
    60
}
