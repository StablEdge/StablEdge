//! 内置示例主题（暖纸、深夜高对比）。素材在 `src-tauri/resources/theme-samples/<名>/`，由
//! `include_bytes!` 内嵌进可执行文件（不进 tauri 资源目录）；manifest 手写，预览图与纹理由
//! `scripts/theme-samples.py render` 生成，`check` 做对比度与体积自检。
//!
//! 首次列主题库时 `seed_missing` 把还没种过的示例拼成临时 `.sdt`，走正常导入
//! （`ThemeSource::Sample`），种过的作者 id 记进 `<themes>/samples.json`。记录过的不再读内嵌文件；
//! 库里已有同作者同 id 的主题时不覆盖，只记为已种。

use super::constants::{STAGING_SUFFIX_HEX_LEN, THEME_PACKAGE_EXTENSION};
use super::error::{ThemeError, ThemeResult};
use super::ids::random_hex;
use super::import::{import_package, ImportRequest};
use super::report::{ThemeImportStage, ThemeSource};
use super::store;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, PoisonError};
use zip::write::SimpleFileOptions;

pub const SAMPLES_FILE: &str = "samples.json";
pub const SAMPLES_SCHEMA_VERSION: u32 = 1;
const TEMP_PACKAGE_PREFIX: &str = "stabledge-theme-sample-";

/// 示例主题包里的一个条目（包内路径 + 内嵌字节）。
pub struct SampleEntry {
    pub name: &'static str,
    pub bytes: &'static [u8],
}

/// 一套示例主题：`author_id` 必须等于它 manifest 里的 `id`（测试断言）。
pub struct Sample {
    pub author_id: &'static str,
    pub entries: &'static [SampleEntry],
}

macro_rules! sample_entry {
    ($dir:literal, $name:literal) => {
        SampleEntry {
            name: $name,
            bytes: include_bytes!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/resources/theme-samples/",
                $dir,
                "/",
                $name
            )),
        }
    };
}

pub static SAMPLES: &[Sample] = &[
    Sample {
        author_id: "stabledge.sample.warm-paper",
        entries: &[
            sample_entry!("warm-paper", "manifest.json"),
            sample_entry!("warm-paper", "preview.png"),
            sample_entry!("warm-paper", "assets/images/paper.png"),
        ],
    },
    Sample {
        author_id: "stabledge.sample.midnight-contrast",
        entries: &[
            sample_entry!("midnight-contrast", "manifest.json"),
            sample_entry!("midnight-contrast", "preview.png"),
            sample_entry!("midnight-contrast", "assets/images/grid.png"),
        ],
    },
];

/// `<themes>/samples.json`。
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedRecord {
    pub schema_version: u32,
    #[serde(default)]
    pub seeded: Vec<String>,
}

/// 同一进程里串行种示例：多个窗口同时打开设置页时不会各种一份。
fn seed_lock() -> &'static Mutex<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    &LOCK
}

/// 种上还没种过的示例主题，返回这次新导入的套数。幂等：种过（或库里已有同 id）的跳过。
/// 单套导入失败只记日志、不记为已种，下次再试；读写 `samples.json` 失败才返回错误。
pub fn seed_missing(themes_root: &Path, app_version: &str) -> ThemeResult<usize> {
    let _lock = seed_lock().lock().unwrap_or_else(PoisonError::into_inner);
    let path = themes_root.join(SAMPLES_FILE);
    let mut record = match store::read_json::<SeedRecord>(&path) {
        Ok(record) => record.unwrap_or_default(),
        Err(error) => {
            // 记录坏了按没种过处理；下面的同 id 检查保证不会重复导入。
            tracing::warn!(code = error.code, "samples.json unreadable; rebuilding");
            SeedRecord::default()
        }
    };
    let mut added = 0;
    for sample in SAMPLES {
        if record.seeded.iter().any(|id| id == sample.author_id) {
            continue;
        }
        if !store::update_candidates(themes_root, Some(sample.author_id))?.is_empty() {
            tracing::warn!(
                author_id = sample.author_id,
                "sample theme already in library; marking as seeded"
            );
        } else if let Err(error) = seed_one(themes_root, app_version, sample) {
            tracing::warn!(
                author_id = sample.author_id,
                code = error.code,
                "seed sample theme failed"
            );
            continue;
        } else {
            added += 1;
        }
        record.schema_version = SAMPLES_SCHEMA_VERSION;
        record.seeded.push(sample.author_id.to_string());
        fs::create_dir_all(themes_root)
            .map_err(|error| ThemeError::io("创建主题目录失败", error))?;
        store::write_json(&path, &record)?;
    }
    Ok(added)
}

fn seed_one(themes_root: &Path, app_version: &str, sample: &Sample) -> ThemeResult<String> {
    let package = TempPackage::write(sample)?;
    let cancel = AtomicBool::new(false);
    let mut progress = |_: ThemeImportStage, _: u64, _: u64, _: Option<&str>| {};
    import_package(ImportRequest {
        package: &package.0,
        themes_root,
        app_version,
        source: ThemeSource::Sample,
        replace_theme_id: None,
        cancel: &cancel,
        progress: &mut progress,
    })
}

/// 系统临时目录里的 `.sdt`：离开作用域就删，成功失败都一样。
pub(crate) struct TempPackage(pub(crate) PathBuf);

impl TempPackage {
    pub(crate) fn write(sample: &Sample) -> ThemeResult<Self> {
        let name = format!(
            "{TEMP_PACKAGE_PREFIX}{}.{THEME_PACKAGE_EXTENSION}",
            random_hex(STAGING_SUFFIX_HEX_LEN)
        );
        // 先建守卫再写：写到一半失败也会删掉半个文件。
        let package = Self(std::env::temp_dir().join(name));
        let failed = |error: &dyn std::fmt::Display| ThemeError::io("写入示例主题包失败", error);
        let file = fs::File::create(&package.0).map_err(|error| failed(&error))?;
        let mut writer = zip::ZipWriter::new(file);
        for entry in sample.entries {
            writer
                .start_file(entry.name, SimpleFileOptions::default())
                .map_err(|error| failed(&error))?;
            writer
                .write_all(entry.bytes)
                .map_err(|error| failed(&error))?;
        }
        writer.finish().map_err(|error| failed(&error))?;
        Ok(package)
    }
}

impl Drop for TempPackage {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
