//! 纯终端客户端的语言包必须是全量（G4）：宿主依赖本库时开 `host-i18n` 只嵌子集，客户端不开。
//! 万一哪天 feature 被统一、客户端也被裁了，这里直接变红：每个「语种 × 命名空间」嵌入的键集合
//! 必须等于语言包文件里的字符串键全集，zh-CN 尤其不能少。
//! （`client-bin` 与 `host-i18n` 同时打开在 `lib.rs` 里直接 `compile_error!`。）

use std::collections::BTreeSet;
use std::path::PathBuf;

use super::bundles;

const LOCALES_DIR: &str = "../src/i18n/locales";

/// 只嵌前缀的命名空间（build.rs 的 `PARTIAL`）：`me` 形态只算这段前缀的键，其余形态一个不嵌。
fn wanted(ns: &str, key: &str) -> bool {
    match bundles::PARTIAL.iter().find(|(name, _)| *name == ns) {
        Some((_, prefix)) => cfg!(feature = "me") && key.starts_with(prefix),
        None => true,
    }
}

/// 语言包文件里该嵌的字符串键全集；文件不存在返回 `None`（同 build.rs：没有就不嵌）。
fn source_keys(tag: &str, ns: &str) -> Option<BTreeSet<String>> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(LOCALES_DIR)
        .join(tag)
        .join(format!("{ns}.json"));
    let raw = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).expect("locale file is valid JSON");
    let map = value.as_object().expect("locale file is a JSON object");
    Some(
        map.iter()
            .filter(|(k, v)| v.is_string() && wanted(ns, k))
            .map(|(k, _)| k.clone())
            .collect(),
    )
}

/// 嵌入的键集合；没嵌入是空集。
fn embedded_keys(index: usize, ns: &str) -> BTreeSet<String> {
    bundles::table(index, ns)
        .map(|table| table.keys().cloned().collect())
        .unwrap_or_default()
}

#[test]
fn client_embeds_every_key_of_every_bundle() {
    let mut checked = 0;
    for (index, tag) in bundles::supported().iter().enumerate() {
        for ns in bundles::NAMESPACES {
            let Some(expected) = source_keys(tag, ns) else {
                continue;
            };
            let embedded = embedded_keys(index, ns);
            let missing: Vec<_> = expected.difference(&embedded).take(5).collect();
            assert!(
                missing.is_empty(),
                "{tag}/{ns}.json not fully embedded, e.g. {missing:?}"
            );
            assert_eq!(embedded, expected, "{tag}/{ns}.json");
            checked += 1;
        }
    }
    assert!(
        checked >= bundles::NAMESPACES.len(),
        "zh-CN bundles must exist"
    );
}

#[test]
fn zh_cn_is_complete() {
    let index = bundles::locale_index(super::DEFAULT_LOCALE).expect("zh-CN is supported");
    for ns in bundles::NAMESPACES {
        let expected = source_keys(super::DEFAULT_LOCALE, ns).expect("zh-CN file exists");
        assert_eq!(embedded_keys(index, ns), expected, "zh-CN/{ns}.json");
    }
}
