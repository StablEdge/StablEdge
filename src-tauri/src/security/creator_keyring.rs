//! 本机插件创作者私钥的 OS keyring 槽。

use super::{error::SecurityError, ApiKeyStore};
use base64::{engine::general_purpose::STANDARD, Engine as _};

/// 本机插件创作者 Ed25519 seed。版本后缀避免未来算法迁移覆盖旧身份。
const PLUGIN_CREATOR_SIGNING_KEY_ENTRY: &str = "plugin_creator_ed25519_seed_v1";

impl ApiKeyStore {
    /// 获取本机插件创作者签名 seed；首次调用时生成并写入 OS keyring。
    ///
    /// 返回固定 32 字节 seed，由插件打包域构造 Ed25519 `SigningKey`。这里不
    /// 返回可序列化字符串，避免调用方误把私钥写入日志或普通配置文件。
    pub fn get_or_create_plugin_creator_seed(&self) -> Result<[u8; 32], SecurityError> {
        // 经 read_raw / write_raw：Linux 上钥匙串没有存处或锁着时直接报错，调用有时限。
        match self.read_raw(PLUGIN_CREATOR_SIGNING_KEY_ENTRY)? {
            Some(encoded) => {
                let bytes = STANDARD.decode(encoded).map_err(|error| {
                    SecurityError::Keyring(format!("decode creator key: {error}"))
                })?;
                bytes.try_into().map_err(|_| {
                    SecurityError::Keyring(
                        "creator signing key length mismatch (expected 32 bytes)".into(),
                    )
                })
            }
            None => {
                use rand::RngCore;
                let mut seed = [0u8; 32];
                rand::rngs::OsRng.fill_bytes(&mut seed);
                self.write_raw(PLUGIN_CREATOR_SIGNING_KEY_ENTRY, &STANDARD.encode(seed))?;
                tracing::info!("Generated local plugin creator signing identity");
                Ok(seed)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_creator_key_entry_name_is_stable() {
        assert_eq!(
            PLUGIN_CREATOR_SIGNING_KEY_ENTRY,
            "plugin_creator_ed25519_seed_v1"
        );
    }
}
