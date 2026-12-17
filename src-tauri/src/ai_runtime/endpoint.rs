//! 双模式配置与端点解析。
//!
//! 两种模式：
//! - `local`：宿主托管的运行时（自己装环境、自己拉起子进程、随机 loopback 端口 +
//!   内存令牌）。令牌从不出宿主内存。
//! - `remote`：用户自己在别处跑起来的服务（局域网 GPU 机器 / 远程服务器 /
//!   本机其它端口），用户填地址与令牌。令牌只进 OS keyring（工程化要求 §七 SEC7
//!   "凭据不落盘"），配置文件里只存地址与模式。
//!
//! 契约两边一致：远程服务必须实现清单声明的健康检查与请求路径，因此"远程"通常
//! 就是把同一个 companion 脚本在别的机器上带 `--allow-remote` 跑起来。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::AiRuntimeService;
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, LEGACY_KEY_GC_MIN_VERSION,
};
use crate::state::paths::DEFAULT_TENANT_ID;

/// 远程令牌在 keyring 里的槽名。
pub(super) const REMOTE_TOKEN_SLOT: &str = "remote_token";
const CONFIG_NAME: &str = "endpoint.json";
/// 远程令牌的最小长度，与 companion 的校验保持一致（它拒绝短于 16 字符的令牌）。
const MIN_REMOTE_TOKEN: usize = 16;

/// 落盘的非敏感配置。**不含令牌**。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeConfig {
    /// `local` | `remote`
    #[serde(default = "default_mode")]
    pub mode: String,
    /// `gpu` | `cpu`。决定装哪一路依赖，以及启动是否带 GPU 专属参数。
    #[serde(default = "default_device")]
    pub device: String,
    /// 远程模式的服务根地址（不含版本前缀）。
    #[serde(default)]
    pub base_url: String,
}

fn default_mode() -> String {
    "local".to_owned()
}

fn default_device() -> String {
    "gpu".to_owned()
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            mode: default_mode(),
            device: default_device(),
            base_url: String::new(),
        }
    }
}

impl RuntimeConfig {
    pub fn is_remote(&self) -> bool {
        self.mode == "remote"
    }

    pub fn wants_gpu(&self) -> bool {
        self.device != "cpu"
    }
}

/// 解析后的请求目标。
pub(super) struct Endpoint {
    /// 形如 `http://127.0.0.1:53124` 或 `https://tts.example.com`，末尾无斜杠。
    pub base: String,
    pub token: String,
}

impl AiRuntimeService {
    fn config_path(&self) -> PathBuf {
        self.root().join(CONFIG_NAME)
    }

    /// 读取配置。文件缺失或损坏都回落默认值——配置读不出来不该让插件打不开。
    pub fn config(&self) -> RuntimeConfig {
        std::fs::read(self.config_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// 写入模式与设备偏好。`token` 为 `Some` 时一并写入 keyring；为 `None` 时保留
    /// 原有令牌（用户只改地址时不必重新输入）。
    pub fn save_config(
        &self,
        mode: &str,
        device: &str,
        base_url: &str,
        token: Option<&str>,
    ) -> Result<RuntimeConfig, String> {
        if !matches!(mode, "local" | "remote") {
            return Err(format!("AI_RUNTIME_MODE_INVALID:{mode}"));
        }
        if !matches!(device, "gpu" | "cpu") {
            return Err(format!("AI_RUNTIME_DEVICE_INVALID:{device}"));
        }
        let base_url = normalize_base_url(base_url);
        if mode == "remote" {
            validate_remote_url(&base_url)?;
            if let Some(token) = token {
                if token.trim().len() < MIN_REMOTE_TOKEN {
                    return Err(format!(
                        "AI_RUNTIME_TOKEN_TOO_SHORT:访问令牌至少 {MIN_REMOTE_TOKEN} 个字符"
                    ));
                }
            } else if self.remote_token()?.is_none() {
                return Err("AI_RUNTIME_TOKEN_REQUIRED:请填写访问令牌".to_owned());
            }
        }
        if let Some(token) = token.map(str::trim).filter(|text| !text.is_empty()) {
            let registry = CredentialRegistry::for_scope(&self.account_scope)
                .map_err(|error| format!("AI_RUNTIME_TOKEN_STORE_FAILED:{error}"))?;
            let locator = CredentialLocator::for_scope(
                &self.account_scope,
                CredentialKind::AiRuntime,
                self.spec().plugin_id(),
                REMOTE_TOKEN_SLOT,
            )
            .map_err(|error| format!("AI_RUNTIME_TOKEN_STORE_FAILED:{error}"))?;
            let legacy = (self.account_scope.auth_tenant_id == "local").then(|| {
                format!(
                    "{DEFAULT_TENANT_ID}:{}:plugin:{}:{REMOTE_TOKEN_SLOT}",
                    self.account_scope.storage_user_key,
                    self.spec().plugin_id()
                )
            });
            registry
                .store_secret(
                    &self.keyring,
                    &locator,
                    token,
                    legacy.as_deref(),
                    LEGACY_KEY_GC_MIN_VERSION,
                )
                .map_err(|error| format!("AI_RUNTIME_TOKEN_STORE_FAILED:{error}"))?;
        }
        let config = RuntimeConfig {
            mode: mode.to_owned(),
            device: device.to_owned(),
            base_url,
        };
        let path = self.config_path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("AI_RUNTIME_IO_FAILED:{error}"))?;
        }
        let body = serde_json::to_vec_pretty(&config)
            .map_err(|error| format!("AI_RUNTIME_IO_FAILED:{error}"))?;
        std::fs::write(&path, body).map_err(|error| format!("AI_RUNTIME_IO_FAILED:{error}"))?;
        Ok(config)
    }

    /// 清除远程配置：删掉 keyring 里的令牌并回到本地模式。
    ///
    /// 与 `uninstall` 刻意分开：那个删的是本地运行时文件，这个删的是远程凭据，
    /// 用户在远程模式下点"卸载"时不该顺手把另一边也清了。
    pub fn clear_remote(&self) -> Result<RuntimeConfig, String> {
        let registry = CredentialRegistry::for_scope(&self.account_scope)
            .map_err(|error| format!("AI_RUNTIME_TOKEN_DELETE_FAILED:{error}"))?;
        let locator = CredentialLocator::for_scope(
            &self.account_scope,
            CredentialKind::AiRuntime,
            self.spec().plugin_id(),
            REMOTE_TOKEN_SLOT,
        )
        .map_err(|error| format!("AI_RUNTIME_TOKEN_DELETE_FAILED:{error}"))?;
        let legacy = if self.account_scope.auth_tenant_id == "local" {
            vec![format!(
                "{DEFAULT_TENANT_ID}:{}:plugin:{}:{REMOTE_TOKEN_SLOT}",
                self.account_scope.storage_user_key,
                self.spec().plugin_id()
            )]
        } else {
            Vec::new()
        };
        registry
            .delete_secret(&self.keyring, &locator, &legacy)
            .map_err(|error| format!("AI_RUNTIME_TOKEN_DELETE_FAILED:{error}"))?;
        let device = self.config().device;
        self.save_config("local", &device, "", None)
    }

    pub(super) fn remote_token(&self) -> Result<Option<String>, String> {
        let registry = CredentialRegistry::for_scope(&self.account_scope)
            .map_err(|error| format!("AI_RUNTIME_TOKEN_READ_FAILED:{error}"))?;
        let locator = CredentialLocator::for_scope(
            &self.account_scope,
            CredentialKind::AiRuntime,
            self.spec().plugin_id(),
            REMOTE_TOKEN_SLOT,
        )
        .map_err(|error| format!("AI_RUNTIME_TOKEN_READ_FAILED:{error}"))?;
        let legacy = if self.account_scope.auth_tenant_id == "local" {
            vec![format!(
                "{DEFAULT_TENANT_ID}:{}:plugin:{}:{REMOTE_TOKEN_SLOT}",
                self.account_scope.storage_user_key,
                self.spec().plugin_id()
            )]
        } else {
            Vec::new()
        };
        registry
            .load_with_legacy(&self.keyring, &locator, &legacy, LEGACY_KEY_GC_MIN_VERSION)
            .map_err(|error| format!("AI_RUNTIME_TOKEN_READ_FAILED:{error}"))
    }

    /// 解析当前该往哪发请求。
    ///
    /// 本地模式要求子进程活着；远程模式只要配置齐全就能发——远端是否活着由健康
    /// 检查回答，不该在这里假设。
    pub(super) async fn resolve_endpoint(&self) -> Result<Endpoint, String> {
        let config = self.config();
        if config.is_remote() {
            let token = self
                .remote_token()?
                .ok_or_else(|| "AI_RUNTIME_NOT_CONFIGURED:缺少远程访问令牌".to_owned())?;
            validate_remote_url(&config.base_url)?;
            return Ok(Endpoint {
                base: config.base_url,
                token,
            });
        }
        let process = self.process.lock().await;
        process
            .as_ref()
            .map(|runtime| Endpoint {
                base: format!("http://127.0.0.1:{}", runtime.port),
                token: runtime.token.clone(),
            })
            .ok_or_else(|| "AI_RUNTIME_NOT_RUNNING".to_owned())
    }
}

/// 去掉末尾斜杠与误填的 `/v1` 后缀——用户从浏览器地址栏复制过来常带这些。
fn normalize_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    trimmed
        .strip_suffix("/v1")
        .unwrap_or(trimmed)
        .trim_end_matches('/')
        .to_owned()
}

/// 远程地址策略。
///
/// 明文 `http` 只允许发往本机与私网：令牌是 Bearer 头，跨公网明文传等于直接泄露。
/// 主机名无法在不做 DNS 解析的前提下判定归属，因此除 `localhost` / `.local` 之外
/// 一律要求 `https`——宁可让用户多配一层 TLS，也不默认把令牌裸奔送出去。
fn validate_remote_url(url: &str) -> Result<(), String> {
    let (scheme, rest) = url
        .split_once("://")
        .ok_or_else(|| "AI_RUNTIME_URL_INVALID:地址需以 http:// 或 https:// 开头".to_owned())?;
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .rsplit_once(':')
        .map(|(host, _port)| host)
        .unwrap_or_else(|| rest.split(['/', '?', '#']).next().unwrap_or_default());
    if host.is_empty() {
        return Err("AI_RUNTIME_URL_INVALID:地址缺少主机名".to_owned());
    }
    match scheme {
        "https" => Ok(()),
        "http" if is_local_or_private(host) => Ok(()),
        "http" => Err(
            "AI_RUNTIME_URL_INSECURE:公网地址必须使用 https，否则访问令牌会以明文传输".to_owned(),
        ),
        other => Err(format!("AI_RUNTIME_URL_INVALID:不支持的协议 {other}")),
    }
}

/// 主机是否属于本机 / 私网 / 链路本地（明文 http 的豁免范围）。
fn is_local_or_private(host: &str) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host.eq_ignore_ascii_case("localhost") || host.to_ascii_lowercase().ends_with(".local") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        // IPv6：回环与唯一本地地址（fc00::/7）、链路本地（fe80::/10）。
        Ok(std::net::IpAddr::V6(ip)) => {
            ip.is_loopback()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
                || (ip.segments()[0] & 0xffc0) == 0xfe80
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_pasted_urls() {
        assert_eq!(
            normalize_base_url(" http://192.168.1.9:7861/ "),
            "http://192.168.1.9:7861"
        );
        assert_eq!(
            normalize_base_url("https://tts.example.com/v1"),
            "https://tts.example.com"
        );
        assert_eq!(
            normalize_base_url("https://tts.example.com/v1/"),
            "https://tts.example.com"
        );
    }

    #[test]
    fn https_is_always_allowed() {
        assert!(validate_remote_url("https://tts.example.com").is_ok());
        assert!(validate_remote_url("https://tts.example.com:8443").is_ok());
    }

    /// 明文 http 只对本机与私网开口，公网必须 https——否则 Bearer 令牌明文过网。
    #[test]
    fn plain_http_is_limited_to_local_networks() {
        for allowed in [
            "http://127.0.0.1:7861",
            "http://localhost:7861",
            "http://192.168.1.9:7861",
            "http://10.0.0.5",
            "http://172.16.3.4:9000",
            "http://gpu-box.local:7861",
            "http://[::1]:7861",
        ] {
            assert!(validate_remote_url(allowed).is_ok(), "应放行 {allowed}");
        }
        for blocked in ["http://tts.example.com", "http://8.8.8.8:7861"] {
            let error = validate_remote_url(blocked).unwrap_err();
            assert!(
                error.starts_with("AI_RUNTIME_URL_INSECURE"),
                "应拦下 {blocked}"
            );
        }
    }

    #[test]
    fn rejects_malformed_and_unsupported_urls() {
        assert!(validate_remote_url("tts.example.com").is_err());
        assert!(validate_remote_url("ftp://tts.example.com").is_err());
        assert!(validate_remote_url("http://").is_err());
    }

    #[test]
    fn config_defaults_to_local_gpu() {
        let config = RuntimeConfig::default();
        assert!(!config.is_remote());
        assert!(config.wants_gpu());
    }
}
