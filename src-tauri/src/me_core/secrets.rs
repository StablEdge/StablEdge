//! 钥匙串条目与 `key_ref` 的对应：config.yaml 里引用一把 Key 写成 `keychain:<provider>/<slot>`。
//!
//! 组件化以后（对齐稿 v0.1 §9.2）明文不再交给任何进程：只在宿主出口代填时从钥匙串现取。

const KEY_REF_PREFIX: &str = "keychain:";
const KEY_REF_SEPARATOR: char = '/';

/// 供应商 id 与 Key 序号只允许字母、数字和 `_ . -`：它们会拼进 `key_ref`，不能带分隔符。
fn is_ref_component(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// 钥匙串条目（resource = 供应商 id，slot = Key 序号）对应的 `keychain:<provider>/<slot>`。
pub(crate) fn key_ref(provider: &str, slot: &str) -> Option<String> {
    (is_ref_component(provider) && is_ref_component(slot))
        .then(|| format!("{KEY_REF_PREFIX}{provider}{KEY_REF_SEPARATOR}{slot}"))
}

/// [`key_ref`] 的反向：拆出供应商 id 与 Key 序号，格式不对返回 `None`。
pub(crate) fn parse_key_ref(value: &str) -> Option<(&str, &str)> {
    let (provider, slot) = value
        .strip_prefix(KEY_REF_PREFIX)?
        .split_once(KEY_REF_SEPARATOR)?;
    (is_ref_component(provider) && is_ref_component(slot)).then_some((provider, slot))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_refs_round_trip_and_reject_separators() {
        let reference = key_ref("deepseek_official", "1").unwrap();
        assert_eq!(reference, "keychain:deepseek_official/1");
        assert_eq!(parse_key_ref(&reference), Some(("deepseek_official", "1")));
        assert!(key_ref("a/b", "1").is_none());
        assert!(key_ref("a", "").is_none());
        assert!(parse_key_ref("env:OPENAI").is_none());
        assert!(parse_key_ref("keychain:a/b/c").is_none());
    }
}
