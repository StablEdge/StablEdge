//! 会话名单条目的来源：区分"扫码时宿主自动加的"与其它（用户手工加的、入站放行的）。
//!
//! 只有扫码自动加的条目会在微信换号（选「替换」）时被宿主收回（Q357）：原扫码人换走了，
//! 他当初顺带拿到的放行不该继续留着。其它来源一律不动。
use super::{ChannelConfig, ConnectorAccountConfig, PeerBinding};
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PeerOrigin {
    /// 微信扫码时宿主把扫码人直接写进名单。
    AutoScan,
    /// 用户手工加的。字段缺省（老配置、前端新增）与它同义：宁可不删，也不能误删。
    Manual,
}

impl PeerOrigin {
    /// 读配置用：认不出的取值返回 `None`（按手工处理），旧版读到新版写的值也不至于整份失败。
    pub(super) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "auto_scan" => Some(Self::AutoScan),
            "manual" => Some(Self::Manual),
            _ => None,
        }
    }
}

impl PeerBinding {
    /// 扫码自动加入名单的条目。
    pub fn auto_scanned(peer_id: String) -> Self {
        Self {
            origin: Some(PeerOrigin::AutoScan),
            ..Self::new(peer_id)
        }
    }

    /// 是否扫码自动加入；没有来源字段的旧条目按手工处理，返回 `false`。
    pub fn is_auto_scanned(&self) -> bool {
        self.origin == Some(PeerOrigin::AutoScan)
    }

    /// 外部（设置页）提交的这一条该带什么来源。只看宿主已存的同一条 `stored`，不信提交里的 `origin`：
    ///
    /// - 宿主没存过这一条 → `None`（按手工）。前端或插件伪造 auto_scan 一律不认。
    /// - 已存 auto_scan，且 label 或 workspace_uuid 改过 → `Manual`：用户接手管理了，换号不再收回。
    /// - 其余情况沿用已存值（auto_scan 没改动仍是 auto_scan；manual / 缺省保持不变）。
    pub fn origin_after_edit(&self, stored: Option<&PeerBinding>) -> Option<PeerOrigin> {
        let stored = stored?;
        let edited = stored.label != self.label || stored.workspace_uuid != self.workspace_uuid;
        if stored.is_auto_scanned() && edited {
            Some(PeerOrigin::Manual)
        } else {
            stored.origin
        }
    }
}

impl ConnectorAccountConfig {
    /// 外部建号提交的名单来源一律不认，全部置为 `None`（按手工）。auto_scan 只由宿主扫码路径写入。
    pub fn forget_client_peer_origins(&mut self) {
        for peer in &mut self.outbound_peer_allowlist {
            peer.origin = None;
        }
    }
}

impl ChannelConfig {
    /// 把整份外部提交的配置里每条名单来源按 [`PeerBinding::origin_after_edit`] 归一，
    /// 同一条以 (account_id, peer_id) 匹配 `stored`。返回因编辑由 auto_scan 转为手工的条数。
    ///
    /// 宿主自己写名单（扫码建号、重扫补人）不走这里，auto_scan 照常写入。
    pub fn adopt_stored_peer_origins(&mut self, stored: &ChannelConfig) -> usize {
        let mut converted = 0;
        for account in &mut self.accounts {
            let stored_peers = stored
                .accounts
                .iter()
                .find(|known| known.account_id == account.account_id)
                .map(|known| known.outbound_peer_allowlist.as_slice())
                .unwrap_or_default();
            for peer in &mut account.outbound_peer_allowlist {
                let previous = stored_peers
                    .iter()
                    .find(|known| known.peer_id == peer.peer_id);
                let origin = peer.origin_after_edit(previous);
                if previous.is_some_and(PeerBinding::is_auto_scanned)
                    && origin == Some(PeerOrigin::Manual)
                {
                    converted += 1;
                }
                peer.origin = origin;
            }
        }
        converted
    }
}
