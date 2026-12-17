//! 本地模型核心对界面的数据结构（总对齐稿 v0.3 §4.4「D3b 命令设计」）。两个形态都编译：
//! 命令在两个形态都注册，生成的 TypeScript 绑定一致；团队版里状态恒为 [`CoreStatus::Unavailable`]。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// 状态变化事件名：载荷是 [`CoreStatus`]，全窗口广播（`docs/events.md` §2.77）。
pub(crate) const EVENT_STATUS_CHANGED: &str = "me_core_status_changed";

/// codegen 枚举源，由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（与 `auth_events::ALL` 同一写法）。
pub(crate) const HOST_EVENTS: &[(&str, &str)] = &[("ME_CORE_STATUS_CHANGED", EVENT_STATUS_CHANGED)];

/// 没有本地核心的形态里，除状态查询外的命令都返回这个错误码。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const ERR_UNAVAILABLE: &str = "ME_CORE_UNAVAILABLE";

/// 核心运行状态（界面显示「模型核心异常」与日志入口用）。不含任何令牌。
/// 两个形态各只构造一部分变体，类型保持一致是为了生成的绑定一致。
/// 组件化以后（对齐稿 v0.1 §9.2）：`ready` 来自 sidecar 握手或 `me.core.reinit` 的结果，
/// `generation` 是组件初始化的代数；`restarting` 跟 sidecar 的重启走。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "state", rename_all = "snake_case")]
#[cfg_attr(not(feature = "me"), allow(dead_code))]
pub enum CoreStatus {
    /// 本形态没有本地核心（团队版）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    Unavailable,
    NotStarted,
    Starting,
    Ready {
        version: String,
        generation: u64,
    },
    Restarting {
        attempt: usize,
    },
    Failed {
        code: String,
        message: String,
    },
}

/// 宿主代调核心配置接口的请求。`path` 必须命中宿主写死的白名单（见 `config_proxy`），
/// 路径参数（插件 id、`key_ref`）由调用方按 URL 规则编码成单个路径段。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(feature = "me"), allow(dead_code))] // 团队版只反序列化、不转发。
pub struct MeCoreConfigRequest {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub query: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub body: Option<serde_json::Value>,
}

/// 核心的原样回复：`body` 是 JSON 时原样给出，不是 JSON（如用量导出的 CSV）时是字符串。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MeCoreConfigResponse {
    pub status: u16,
    pub body: serde_json::Value,
}

/// 一把 Key 允许发往的地址（宿主保管的来源信任表，对齐稿 v0.1 §9.3 第 3 条）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(feature = "me"), allow(dead_code))]
pub struct MeKeyOrigins {
    pub key_ref: String,
    pub origins: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_serializes_without_tokens() {
        let json = serde_json::to_string(&CoreStatus::Ready {
            version: "v".into(),
            generation: 2,
        })
        .unwrap();
        assert_eq!(json, r#"{"state":"ready","version":"v","generation":2}"#);
        assert_eq!(
            serde_json::to_string(&CoreStatus::Unavailable).unwrap(),
            r#"{"state":"unavailable"}"#
        );
    }

    #[test]
    fn event_name_is_snake_case() {
        for &(name, value) in HOST_EVENTS {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "event {name} must be snake_case, got: {value}"
            );
        }
    }
}
