//! 生成语言包的嵌入清单（`$OUT_DIR/i18n_files.rs`），见 `src/i18n/bundles.rs`。
//!
//! 语言包和图形版放在一起（`src/i18n/locales/<lang>/<ns>.json`）。`tui.json` 写代码阶段只有
//! zh-CN、en-US，其余语种等统一补译后才有；直接写死 15 个 `include_str!` 会在文件还没有时
//! 编不过，所以这里按「文件在不在」生成 `Some(include_str!(…))` / `None`，补译落地后自动嵌入。
//!
//! 宿主 crate（src-tauri）依赖本库时打开 `host-i18n`（G4，用户 12-01 定）：宿主只用得到其中几百个
//! 键，却会把 5 个命名空间 × 15 种语言整份嵌进去（约 8 MB）。打开后每份语言包先按
//! `host-i18n-keys.json` 过滤、写进 `$OUT_DIR/i18n-host/`，嵌入过滤后的那份。清单由
//! `scripts/gen-tui-host-i18n-keys.mjs` 扫宿主源码生成，`--check` 兜底（见该脚本头部）。
//! 纯终端客户端（tui/Cargo.toml 单独编）不开这个 feature，照旧嵌全量，一个键都不少。
//!
//! 图形包的命令行小程序 `stabledge`（`cli-bin`，Q-316/318）同样裁剪：留下宿主清单（宿主经 `message_key` 发来的
//! 键都在里面）再加手写的 `cli-i18n-keys.json`（acp / exec 和它们用到的连接、握手文案，按前缀列）。
//!
//! 解析 JSON 用 serde_json（构建依赖，与库依赖同一版本，两份 Cargo.lock 都不变）。

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

/// 同前端 `src/i18n/constants.ts::SUPPORTED_LOCALES`（顺序无关，第一个是缺省语言）。
const LOCALES: [&str; 15] = [
    "zh-CN", "zh-TW", "zh-HK", "en-US", "es-ES", "fr-FR", "pt-BR", "de-DE", "ru-RU", "ar-EG",
    "ko-KR", "ja-JP", "bn-BD", "ms-MY", "th-TH",
];

/// 嵌入的命名空间：终端版自己的 `tui`，加上复用到的图形版命名空间（只列用到的）。
const NAMESPACES: [&str; 6] = ["tui", "chat", "auth", "kb", "tasks", "settings"];

/// 只嵌一段前缀的命名空间（整份太大）：`settings` 只有 StablEdge Me 的 `/models` 用，只嵌 `meCore.`，
/// 且只在 `me` 形态嵌（团队版不嵌，查键回落成键名）。
const PARTIAL: [(&str, &str); 1] = [("settings", "meCore.")];
const ME_FEATURE_ENV: &str = "CARGO_FEATURE_ME";

/// 语言包目录（相对本 crate）。
const LOCALES_DIR: &str = "../src/i18n/locales";
const OUT_FILE: &str = "i18n_files.rs";

/// 宿主嵌入键清单（相对本 crate，生成文件）与打开它的 feature。
const HOST_KEYS_FILE: &str = "host-i18n-keys.json";
const HOST_FEATURE_ENV: &str = "CARGO_FEATURE_HOST_I18N";
/// 命令行小程序的补充清单（手写，相对本 crate）与打开它的 feature；与宿主清单取并集。
const CLI_KEYS_FILE: &str = "cli-i18n-keys.json";
const CLI_FEATURE_ENV: &str = "CARGO_FEATURE_CLI_BIN";
/// 过滤后的语言包写在 `$OUT_DIR` 下的这个子目录。
const HOST_OUT_DIR: &str = "i18n-host";
/// 清单条目以点结尾的是前缀。
const PREFIX_END: char = '.';
/// 复数后缀：清单写基键，这些变体一起留下。
const PLURAL_SUFFIXES: [&str; 6] = ["_zero", "_one", "_two", "_few", "_many", "_other"];

/// 命名空间 → 清单条目。
type HostKeys = BTreeMap<String, Vec<String>>;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets it"));
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("cargo sets it"));
    let host_keys = if std::env::var_os(CLI_FEATURE_ENV).is_some() {
        let mut keys = load_host_keys(&manifest, HOST_KEYS_FILE);
        for (ns, entries) in load_host_keys(&manifest, CLI_KEYS_FILE) {
            keys.entry(ns).or_default().extend(entries);
        }
        Some(keys)
    } else {
        std::env::var_os(HOST_FEATURE_ENV).map(|_| load_host_keys(&manifest, HOST_KEYS_FILE))
    };
    let me = std::env::var_os(ME_FEATURE_ENV).is_some();
    let root = manifest.join(LOCALES_DIR);
    let mut code = String::new();
    let _ = writeln!(
        code,
        "pub(super) const LOCALES: [&str; {}] = {LOCALES:?};",
        LOCALES.len()
    );
    let _ = writeln!(
        code,
        "pub(super) const NAMESPACES: [&str; {}] = {NAMESPACES:?};",
        NAMESPACES.len()
    );
    // 单测核对「嵌了多少」时同一口径（`full_bundle_tests.rs`）。
    let _ = writeln!(
        code,
        "#[cfg(all(test, not(feature = \"host-i18n\")))]\npub(super) const PARTIAL: [(&str, &str); {}] = {PARTIAL:?};",
        PARTIAL.len()
    );
    let _ = writeln!(
        code,
        "pub(super) const FILES: [[Option<&str>; {}]; {}] = [",
        NAMESPACES.len(),
        LOCALES.len()
    );
    for locale in LOCALES {
        let dir = root.join(locale);
        // 目录级：语种目录里加了文件（补译落地）也会重新生成。
        println!("cargo:rerun-if-changed={}", dir.display());
        code.push_str("    [");
        for ns in NAMESPACES {
            let source = dir.join(format!("{ns}.json"));
            let partial = PARTIAL
                .iter()
                .find(|(name, _)| *name == ns)
                .map(|(_, p)| *p);
            let embedded = match (&host_keys, partial) {
                (None, None) => source.is_file().then(|| watched(source)),
                (None, Some(prefix)) if me => filtered(
                    &source,
                    locale,
                    ns,
                    &|key| key.starts_with(prefix),
                    &out_dir,
                ),
                (None, Some(_)) => None,
                (Some(keys), _) => {
                    let entries = keys.get(ns).map(Vec::as_slice).unwrap_or_default();
                    filtered(&source, locale, ns, &|key| keeps(entries, key), &out_dir)
                }
            };
            code.push_str(&entry(embedded.as_deref()));
            code.push_str(", ");
        }
        code.push_str("],\n");
    }
    code.push_str("];\n");
    std::fs::write(out_dir.join(OUT_FILE), code).expect("write i18n_files.rs");
}

fn watched(path: PathBuf) -> PathBuf {
    println!("cargo:rerun-if-changed={}", path.display());
    path
}

fn entry(path: Option<&Path>) -> String {
    match path {
        Some(path) => {
            let text = path.display().to_string();
            format!("Some(include_str!({text:?}))")
        }
        None => "None".to_owned(),
    }
}

/// 读嵌入键清单（宿主的生成文件、小程序的手写文件）；`//` 之类不是数组的字段（说明）跳过。
/// 缺文件或坏文件直接编不过（宿主清单由 node scripts/gen-tui-host-i18n-keys.mjs 生成）。
fn load_host_keys(manifest: &Path, file: &str) -> HostKeys {
    let path = watched(manifest.join(file));
    let raw =
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("tui/{file} 不可读：{error}"));
    let map: Map<String, Value> = serde_json::from_str(&raw)
        .unwrap_or_else(|error| panic!("tui/{file} 应是 JSON 对象：{error}"));
    map.into_iter()
        .filter_map(|(ns, value)| match value {
            Value::Array(items) => {
                let entries = items
                    .into_iter()
                    .filter_map(|item| item.as_str().map(str::to_owned))
                    .collect();
                Some((ns, entries))
            }
            _ => None,
        })
        .collect()
}

/// 按清单（或前缀）过滤一份语言包，写进 `$OUT_DIR/i18n-host/`，返回要嵌入的路径；
/// 源文件不存在或一个键都不留时 `None`（同没嵌入：查键回落到 zh-CN 或键名）。
fn filtered(
    source: &Path,
    locale: &str,
    ns: &str,
    wanted: &dyn Fn(&str) -> bool,
    out_dir: &Path,
) -> Option<PathBuf> {
    if !source.is_file() {
        return None;
    }
    let source = watched(source.to_path_buf());
    // 坏文件当空表（同运行时 `bundles::parse`）。
    let raw = std::fs::read_to_string(&source).unwrap_or_default();
    let table: Map<String, Value> = serde_json::from_str(&raw).unwrap_or_default();
    let kept: Map<String, Value> = table
        .into_iter()
        .filter(|(key, value)| value.is_string() && wanted(key))
        .collect();
    if kept.is_empty() {
        return None;
    }
    let dir = out_dir.join(HOST_OUT_DIR);
    std::fs::create_dir_all(&dir).expect("create $OUT_DIR/i18n-host");
    let target = dir.join(format!("{locale}.{ns}.json"));
    std::fs::write(&target, Value::Object(kept).to_string()).expect("write filtered bundle");
    Some(target)
}

/// 键是否在清单里：前缀条目按开头匹配，单键条目连带复数变体。
/// 与 `scripts/gen-tui-host-i18n-keys.mjs` 的 `covers` 同一口径。
fn keeps(entries: &[String], key: &str) -> bool {
    let base = PLURAL_SUFFIXES
        .iter()
        .find_map(|suffix| key.strip_suffix(suffix))
        .unwrap_or(key);
    entries.iter().any(|entry| {
        if entry.ends_with(PREFIX_END) {
            key.starts_with(entry.as_str())
        } else {
            entry == key || entry == base
        }
    })
}
