//! 一条手机连接从哪来：局域网直连（对端 IP + 证书指纹）或中转（incoming 的 addr / tag）。
//!
//! 防爆破表按来源 IP 计数（走中转时是手机真实 IP，relay-service.md §4.2）；中转的设备会话只认
//! 票据上那台，并且握手里的手机静态公钥必须与配对时记下的一致，否则按吊销处理。
use std::net::{IpAddr, SocketAddr};

use super::devices::{CompanionFile, PhoneKey, PhoneKeySource};
use super::link::Link;
use super::protocol::Frame;
use super::relay::control::{Incoming, IncomingTag};
use super::relay::noise::Key32;
use super::relay::sign::{b64u, decode_key};
use super::service::{companion_path, now_ms, now_secs, SERVICE};
use super::token::constant_time_eq;

/// 局域网配对时手机在 `pair.hello` 里带上的 Noise 静态公钥（relay-service.md §5.3 第 1 步）。
const HELLO_NOISE_STATIC: &str = "noise_static";
/// 配对确认事件里的来源标注（`MobilePairRequestPayload.via`），前端按它显示「经中转」。
pub(super) const VIA_LAN: &str = "lan";
pub(super) const VIA_RELAY: &str = "relay";

pub(super) struct Origin {
    pub ip: Option<IpAddr>,
    /// 配对确认框里给用户核对的地址。
    pub address: String,
    /// 局域网挑战应答绑定的证书指纹；中转改用 Noise 握手哈希，这里留空。
    pub fingerprint: String,
    /// 中转 `d:` 会话不许配对。
    pub allow_pair: bool,
    /// 中转 `d:` 会话只认这台设备。
    pub device: Option<String>,
    /// [`VIA_LAN`] / [`VIA_RELAY`]。
    pub via: &'static str,
}

impl Origin {
    pub fn lan(peer: SocketAddr, fingerprint: String) -> Self {
        Self {
            ip: Some(peer.ip()),
            address: peer.ip().to_string(),
            fingerprint,
            allow_pair: true,
            device: None,
            via: VIA_LAN,
        }
    }

    pub fn relay(incoming: &Incoming) -> Self {
        let device = match &incoming.tag {
            IncomingTag::Pair => None,
            IncomingTag::Device(id) => Some(id.clone()),
        };
        Self {
            ip: incoming.addr.parse().ok(),
            address: incoming.addr.clone(),
            fingerprint: String::new(),
            allow_pair: device.is_none(),
            device,
            via: VIA_RELAY,
        }
    }

    /// 出示配对令牌并挂起等本机确认，返回码编号。中转 `d:` 会话不许配对，也不碰令牌。
    pub fn hold_token(&self, presented: &str) -> Option<u64> {
        if !self.allow_pair {
            return None;
        }
        let mut tokens = SERVICE.tokens.lock().unwrap_or_else(|e| e.into_inner());
        tokens.hold(presented, now_secs()).ok()
    }

    pub fn record_failure(&self) {
        if let Some(ip) = self.ip {
            SERVICE.record_failure(ip, now_ms());
        }
    }

    /// 挑战应答前的身份门槛；读当前账号的设备账本。
    pub fn admits(&self, device_id: &str, presented: Option<Key32>) -> bool {
        self.admits_with(
            &CompanionFile::load(&companion_path()),
            device_id,
            presented,
        )
    }

    pub(super) fn admits_with(
        &self,
        file: &CompanionFile,
        device_id: &str,
        presented: Option<Key32>,
    ) -> bool {
        if self
            .device
            .as_deref()
            .is_some_and(|expected| expected != device_id)
        {
            return false;
        }
        let Some(presented) = presented else {
            return true;
        };
        let presented = b64u(&presented);
        file.phone_keys.get(device_id).is_some_and(|key| {
            constant_time_eq(key.phone_static_pub.as_bytes(), presented.as_bytes())
        })
    }
}

/// 本机用户的决定：允许即核销令牌，拒绝 / 超时恢复可用。
pub(super) fn release_token(generation: u64, granted: bool) {
    let mut tokens = SERVICE.tokens.lock().unwrap_or_else(|e| e.into_inner());
    tokens.release(generation, granted);
}

/// 配对成功时要记下的手机静态公钥：中转取自握手，局域网取自 `pair.hello.noise_static`。
pub(super) fn phone_key(link: &Link, hello: &Frame) -> Option<PhoneKey> {
    if let Some(remote) = link.phone_static() {
        return Some(PhoneKey {
            phone_static_pub: b64u(&remote),
            source: PhoneKeySource::Relay,
        });
    }
    let presented = hello.str_field(HELLO_NOISE_STATIC)?;
    decode_key(presented).map(|key| PhoneKey {
        phone_static_pub: b64u(&key),
        source: PhoneKeySource::Lan,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn relay_origin(tag: IncomingTag) -> Origin {
        Origin::relay(&Incoming {
            sid: "s_1".into(),
            tag,
            addr: "203.0.113.7".into(),
        })
    }

    fn file_with(device_id: &str, key: &Key32) -> CompanionFile {
        let mut file = CompanionFile::default();
        file.phone_keys.insert(
            device_id.into(),
            PhoneKey {
                phone_static_pub: b64u(key),
                source: PhoneKeySource::Relay,
            },
        );
        file
    }

    #[test]
    fn relay_origin_uses_phone_addr_and_tag() {
        let pair = relay_origin(IncomingTag::Pair);
        assert!(pair.allow_pair);
        assert_eq!(pair.via, VIA_RELAY);
        assert_eq!(pair.ip, "203.0.113.7".parse().ok());
        let device = relay_origin(IncomingTag::Device("dev_a".into()));
        assert!(!device.allow_pair);
        assert_eq!(device.device.as_deref(), Some("dev_a"));
        let lan = Origin::lan("192.168.1.9:5000".parse().unwrap(), "fp".into());
        assert_eq!(
            (lan.address.as_str(), lan.allow_pair),
            ("192.168.1.9", true)
        );
        assert_eq!(lan.via, VIA_LAN);
    }

    #[test]
    fn device_sessions_require_matching_device_and_static_key() {
        let key = [3u8; 32];
        let file = file_with("dev_a", &key);
        let origin = relay_origin(IncomingTag::Device("dev_a".into()));
        assert!(origin.admits_with(&file, "dev_a", Some(key)));
        // 换了手机密钥（或别人拿着票据）：拒绝。
        assert!(!origin.admits_with(&file, "dev_a", Some([4u8; 32])));
        // auth.hello 报的设备与票据不符。
        assert!(!origin.admits_with(&file, "dev_b", Some(key)));
        // 没记过公钥的设备不能走中转。
        assert!(!origin.admits_with(&CompanionFile::default(), "dev_a", Some(key)));
        // 局域网没有 Noise 公钥，照旧只靠挑战应答。
        let lan = Origin::lan("192.168.1.9:5000".parse().unwrap(), "fp".into());
        assert!(lan.admits_with(&CompanionFile::default(), "dev_a", None));
    }
}
