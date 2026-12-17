use std::collections::BTreeMap;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use semver::Version;
use serde::{Deserialize, Serialize};

use crate::plugin_worker::types::WorkerExecutionPolicy;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct GlobalWorkerResourceLimits {
    pub memory_mb: u32,
    pub cpu_percent: u32,
    pub max_concurrency: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct GlobalWorkerManifest {
    pub schema_version: u32,
    pub service_id: String,
    pub name: String,
    pub version: String,
    pub api_version: String,
    pub protocol_version: String,
    pub entrypoint: String,
    pub runtime: String,
    #[serde(default)]
    pub singleton: bool,
    pub methods: Vec<String>,
    pub permissions: Vec<String>,
    pub resource_limits: GlobalWorkerResourceLimits,
    /// 服务自己声明的执行档位，调用方传的 policy 不能超过它；缺省按 sandbox。
    /// trusted 在运行时与 sandbox 相同；只有 unrestricted 要用户按「调用方插件 + 服务」授权
    /// （判定见 `plugin_worker::broker::service_policy`）。缺省时不序列化，旧签名不受影响。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub execution_policy: Option<WorkerExecutionPolicy>,
    pub platforms: Vec<String>,
    pub files: BTreeMap<String, String>,
    pub publisher: String,
    pub publisher_key_id: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct GlobalWorkerServiceRecord {
    pub manifest: GlobalWorkerManifest,
    pub status: String,
}

impl GlobalWorkerManifest {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let value: Self =
            serde_json::from_slice(bytes).map_err(|error| format!("invalid manifest: {error}"))?;
        value.validate()?;
        Ok(value)
    }

    pub fn api_major(&self) -> Result<u32, String> {
        Ok(Version::parse(&self.api_version)
            .map_err(|_| "invalid api_version".to_owned())?
            .major as u32)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1
            || self.protocol_version != "2.0"
            || self.service_id.len() > 128
            || !valid_id(&self.service_id)
            || !valid_id(&self.publisher_key_id)
            || !matches!(self.runtime.as_str(), "python" | "node" | "executable")
            || self.methods.is_empty()
            || self.methods.len() > 128
            || self.methods.iter().any(|method| !valid_method(method))
            || self.entrypoint.is_empty()
            || !safe_worker_path(&self.entrypoint)
            || !self.files.contains_key(&self.entrypoint)
            || self.files.is_empty()
            || self
                .files
                .iter()
                .any(|(path, hash)| !safe_worker_path(path) || !valid_sha256(hash))
        {
            return Err("GLOBAL_WORKER_INVALID_MANIFEST".to_owned());
        }
        Version::parse(&self.version).map_err(|_| "invalid version".to_owned())?;
        Version::parse(&self.api_version).map_err(|_| "invalid api_version".to_owned())?;
        if !(64..=8192).contains(&self.resource_limits.memory_mb)
            || !(1..=100).contains(&self.resource_limits.cpu_percent)
            || !(1..=64).contains(&self.resource_limits.max_concurrency)
        {
            return Err("GLOBAL_WORKER_INVALID_LIMITS".to_owned());
        }
        Ok(())
    }

    pub fn verify_signature(&self, key: &VerifyingKey) -> Result<(), String> {
        let raw = STANDARD
            .decode(self.signature.as_bytes())
            .map_err(|_| "GLOBAL_WORKER_INVALID_SIGNATURE".to_owned())?;
        let signature = Signature::from_slice(&raw)
            .map_err(|_| "GLOBAL_WORKER_INVALID_SIGNATURE".to_owned())?;
        let mut unsigned = self.clone();
        unsigned.signature.clear();
        let mut payload = b"STABLEDGE_GLOBAL_WORKER_MANIFEST_V1\0".to_vec();
        payload.extend(
            serde_jcs::to_vec(&unsigned)
                .map_err(|_| "GLOBAL_WORKER_INVALID_SIGNATURE".to_owned())?,
        );
        key.verify(&payload, &signature)
            .map_err(|_| "GLOBAL_WORKER_INVALID_SIGNATURE".to_owned())
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
}

fn valid_method(value: &str) -> bool {
    value.len() <= 128 && valid_id(value)
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// 逐段规则与插件清单共用；global worker 清单历来不收 `\`，这条额外约束保留，
/// 且不再随平台变化（原先只在类 Unix 上生效）。
fn safe_worker_path(value: &str) -> bool {
    !value.contains('\\') && crate::plugin::manifest::safe_relative_str(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal_entrypoint() {
        let mut files = BTreeMap::new();
        files.insert("../worker.py".to_owned(), "0".repeat(64));
        let manifest = GlobalWorkerManifest {
            schema_version: 1,
            service_id: "example.ocr".to_owned(),
            name: "OCR".to_owned(),
            version: "1.0.0".to_owned(),
            api_version: "1.0.0".to_owned(),
            protocol_version: "2.0".to_owned(),
            entrypoint: "../worker.py".to_owned(),
            runtime: "python".to_owned(),
            singleton: false,
            methods: vec!["ocr.extract".to_owned()],
            permissions: vec![],
            resource_limits: GlobalWorkerResourceLimits {
                memory_mb: 256,
                cpu_percent: 50,
                max_concurrency: 1,
            },
            execution_policy: None,
            platforms: vec!["windows-x86_64".to_owned()],
            files,
            publisher: "Example".to_owned(),
            publisher_key_id: "example".to_owned(),
            signature: String::new(),
        };
        assert!(manifest.validate().is_err());
    }

    #[test]
    fn manifest_paths_use_segment_rules_on_every_platform() {
        for value in [
            "C:x",
            "a:b",
            "payload//a",
            "a/./b",
            "a/b/",
            "..",
            r"a\b",
            r"a\..\b",
        ] {
            assert!(!safe_worker_path(value), "{value:?} must be rejected");
        }
        assert!(safe_worker_path("payload/worker/main.py"));
    }
}
