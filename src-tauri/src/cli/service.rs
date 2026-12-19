//! 登记表业务：列表、可用名单、扫描、添加、修改、启用、删除、重新检测。
//!
//! - 每个写操作都在 [`store::write_lock`] 内「读 → 改 → 写」，写成功后经 `notify` 广播一次
//!   `cli_catalog_changed`（命令层传 [`super::events::catalog_changed`]，测试传记录器）；
//! - 检测（跑 `--version`）放在锁外并发进行，锁内只合并结果，免得一次扫描长时间挡住其他写；
//! - 扫描只把**找到的**候选加进来（`source=scanned`、`enabled=false`），已有条目只更新
//!   path / version / status / last_checked_at，不动 summary 与 enabled；
//! - npx 条目（契约 §2.1）走 [`super::npx`] 检测，path 与 npx_spec 二选一；写盘后与生成索引时同步 shim。

use super::catalog;
use super::codes::{CliError, CliResult};
use super::constants::{CATALOG_ALL, SCAN_CANDIDATES};
use super::detect::{self, Detection, Target};
use super::events;
use super::filter;
use super::gateway_types::{index_response, IndexResponse};
use super::store;
use super::types::{
    CliAvailableTool, CliCatalogChangedPayload, CliToolEntry, CliToolInput, CliToolPatch,
    CliToolSource, CliToolStatus,
};
use super::validate;
use std::path::Path;

/// 广播出口；命令层用 [`events::catalog_changed`]。
pub trait Notify: Fn(CliCatalogChangedPayload) + Sync {}
impl<T: Fn(CliCatalogChangedPayload) + Sync> Notify for T {}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn list(user_root: &Path) -> CliResult<Vec<CliToolEntry>> {
    store::load(user_root)
}

/// F17 用：可用 CLI（与 [`index`] 同一个筛选函数）。
pub fn list_available(user_root: &Path) -> CliResult<Vec<CliAvailableTool>> {
    Ok(filter::available(&store::load(user_root)?))
}

/// `/secure/cli/index` 用：可用 CLI 的网关投影。
pub fn index(user_root: &Path) -> CliResult<IndexResponse> {
    super::shim::sync_registered(user_root);
    let response = index_response(&store::load(user_root)?);
    // macOS（mac 分支）：该有 shim 却没写成（被用户文件占名、写盘失败）时，invocation 退回登记的绝对路径。
    #[cfg(target_os = "macos")]
    let response = super::shim_macos::index_with_path_fallback(user_root, response);
    Ok(response)
}

/// 把一次检测写进条目；返回条目是否有变化（不计检测时间）。
pub fn apply_detection(entry: &mut CliToolEntry, detection: Detection, now: i64) -> bool {
    let before = (entry.path.clone(), entry.version.clone(), entry.status);
    if detection.path.is_some() {
        entry.path = detection.path;
    }
    entry.version = detection.version;
    entry.status = detection.status;
    entry.last_checked_at = Some(now);
    before != (entry.path.clone(), entry.version.clone(), entry.status)
}

/// 扫描结果合并进登记表；返回（新增数, 变化数）。
pub fn merge_scan(
    entries: &mut Vec<CliToolEntry>,
    detections: Vec<(String, Detection)>,
    now: i64,
) -> (usize, usize) {
    let (mut added, mut changed) = (0, 0);
    for (name, detection) in detections {
        if let Some(entry) = entries.iter_mut().find(|e| e.name == name) {
            changed += usize::from(apply_detection(entry, detection, now));
        } else if detection.status != CliToolStatus::NotFound {
            let mut entry = blank(&name, CliToolSource::Scanned);
            entry.summary = preset_summary(&name).to_owned();
            apply_detection(&mut entry, detection, now);
            entries.push(entry);
            added += 1;
        }
    }
    (added, changed)
}

/// 扫描新建条目的预置用途（推荐目录数据）；不在目录里时为空串。
fn preset_summary(name: &str) -> &'static str {
    catalog::preset_summary(name).unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn blank_for_tests(name: &str) -> CliToolEntry {
    blank(name, CliToolSource::Manual)
}

fn blank(name: &str, source: CliToolSource) -> CliToolEntry {
    CliToolEntry {
        name: name.to_owned(),
        path: None,
        version: None,
        summary: String::new(),
        secret_env_names: Vec::new(),
        enabled: false,
        source,
        status: CliToolStatus::NotFound,
        last_checked_at: None,
        npx_spec: None,
        npx_ignore_scripts: true,
        in_bundled_runtime: false,
        catalog_id: None,
    }
}

fn target_of(entry: &CliToolEntry) -> Target {
    Target {
        name: entry.name.clone(),
        path: entry.path.clone(),
        npx_spec: entry.npx_spec.clone(),
    }
}

/// 锁内读改写并广播；`mutate` 返回广播 payload。
pub(crate) async fn mutate<F>(
    user_root: &Path,
    notify: &impl Notify,
    apply: F,
) -> CliResult<Vec<CliToolEntry>>
where
    F: FnOnce(&mut Vec<CliToolEntry>) -> CliResult<CliCatalogChangedPayload>,
{
    let _lock = store::write_lock().await;
    let mut entries = store::load(user_root)?;
    let payload = apply(&mut entries)?;
    store::save(user_root, &mut entries)?;
    super::shim::sync(user_root, &entries);
    notify(payload);
    Ok(entries)
}

pub async fn scan(user_root: &Path, notify: &impl Notify) -> CliResult<Vec<CliToolEntry>> {
    let snapshot = store::load(user_root)?;
    let mut names: Vec<&str> = SCAN_CANDIDATES.to_vec();
    names.extend(catalog::scan_names().filter(|name| !SCAN_CANDIDATES.contains(name)));
    let targets = names
        .into_iter()
        .map(|name| match snapshot.iter().find(|e| e.name == name) {
            Some(entry) => target_of(entry),
            None => Target::named(name),
        })
        .collect();
    let detections = detect::detect_all(targets, user_root).await;
    let now = now_ms();
    mutate(user_root, notify, |entries| {
        let (added, changed) = merge_scan(entries, detections, now);
        Ok(events::payload(CATALOG_ALL, added, changed, 0))
    })
    .await
}

pub async fn add(
    user_root: &Path,
    input: CliToolInput,
    notify: &impl Notify,
) -> CliResult<Vec<CliToolEntry>> {
    // 手动添加是用户明确要用它：直接启用（扫描发现的、Agent 安装的默认不启用）。
    add_with_enabled(user_root, input, true, notify).await
}

/// 同 [`add`]，由调用方决定新条目是否启用（W4b cli_install 登记时传 false）。
pub(crate) async fn add_with_enabled(
    user_root: &Path,
    input: CliToolInput,
    enabled: bool,
    notify: &impl Notify,
) -> CliResult<Vec<CliToolEntry>> {
    validate::name(&input.name)?;
    let summary = validate::summary(input.summary.as_deref().unwrap_or_default())?;
    let secret_env_names = validate::secret_env_names(&input.secret_env_names.unwrap_or_default())?;
    let (path, npx_spec) = validate::source(input.path.as_deref(), input.npx_spec.as_deref())?;
    let target = Target {
        name: input.name.clone(),
        path: path.clone(),
        npx_spec: npx_spec.clone(),
    };
    let detection = detect::detect_target(&target, user_root).await;
    let now = now_ms();
    mutate(user_root, notify, |entries| {
        if entries.iter().any(|e| e.name == input.name) {
            return Err(CliError::invalid(format!(
                "CLI `{}` already exists",
                input.name
            )));
        }
        let mut entry = blank(&input.name, CliToolSource::Manual);
        entry.path = path;
        entry.summary = summary;
        entry.secret_env_names = secret_env_names;
        entry.npx_spec = npx_spec;
        entry.npx_ignore_scripts = input.npx_ignore_scripts.unwrap_or(true);
        entry.enabled = enabled;
        apply_detection(&mut entry, detection, now);
        entries.push(entry);
        Ok(events::payload(&input.name, 1, 0, 0))
    })
    .await
}

pub async fn update(
    user_root: &Path,
    name: &str,
    patch: CliToolPatch,
    notify: &impl Notify,
) -> CliResult<Vec<CliToolEntry>> {
    let summary = patch
        .summary
        .as_deref()
        .map(validate::summary)
        .transpose()?;
    let secret_env_names = patch
        .secret_env_names
        .as_deref()
        .map(validate::secret_env_names)
        .transpose()?;
    let current = store::load(user_root)?
        .into_iter()
        .find(|e| e.name == name)
        .ok_or_else(|| CliError::not_found(name))?;
    let source = patched_source(&current, &patch)?;
    // 契约 §2.1：Patch 里不填按 true（不跑安装脚本）处理。
    let ignore_scripts = patch.npx_ignore_scripts.unwrap_or(true);
    // 当前来源下的字段变了（本机路径条目的 path 含空串 = 清空；npx 条目换 spec）就重新检测。
    let detection = match source {
        Some(target) => Some((detect::detect_target(&target, user_root).await, target)),
        None => None,
    };
    let now = now_ms();
    mutate(user_root, notify, |entries| {
        let entry = store::find_mut(entries, name)?;
        if let Some(summary) = summary {
            entry.summary = summary;
        }
        if let Some(names) = secret_env_names {
            entry.secret_env_names = names;
        }
        entry.npx_ignore_scripts = ignore_scripts;
        if let Some((detection, target)) = detection {
            entry.path = target.path;
            entry.npx_spec = target.npx_spec;
            apply_detection(entry, detection, now);
        }
        Ok(events::payload(name, 0, 1, 0))
    })
    .await
}

/// 修改后的来源；没有要改的来源字段时为 None（不重新检测）。
///
/// 来源创建后不能改（契约 §2.1）：本机路径条目只能改 path（空串 = 回到按名字在 PATH 里找），
/// 传非空 npx_spec 即拒绝；npx 条目只能改 spec（不能清空），传非空 path 即拒绝。
/// 字段为 None 表示不改；另一来源的空串视同没给。
pub fn patched_source(current: &CliToolEntry, patch: &CliToolPatch) -> CliResult<Option<Target>> {
    let given = |value: &Option<String>| value.as_deref().filter(|v| !v.is_empty()).is_some();
    let target = |path: Option<String>, npx_spec: Option<String>| Target {
        name: current.name.clone(),
        path,
        npx_spec,
    };
    if current.npx_spec.is_some() {
        if given(&patch.path) {
            return Err(CliError::invalid(
                "the source of an npx CLI cannot change: path is not allowed",
            ));
        }
        return match patch.npx_spec.as_deref() {
            None => Ok(None),
            Some(raw) => match validate::npx_spec(Some(raw))? {
                Some(spec) => Ok(Some(target(None, Some(spec)))),
                None => Err(CliError::invalid(
                    "the npx spec of an npx CLI cannot be cleared",
                )),
            },
        };
    }
    if given(&patch.npx_spec) {
        return Err(CliError::invalid(
            "the source of a local CLI cannot change: npx spec is not allowed",
        ));
    }
    Ok(patch
        .path
        .as_deref()
        .map(|raw| validate::path(Some(raw)))
        .transpose()?
        .map(|path| target(path, None)))
}

pub async fn set_enabled(
    user_root: &Path,
    name: &str,
    enabled: bool,
    notify: &impl Notify,
) -> CliResult<Vec<CliToolEntry>> {
    mutate(user_root, notify, |entries| {
        store::find_mut(entries, name)?.enabled = enabled;
        Ok(events::payload(name, 0, 1, 0))
    })
    .await
}

pub async fn remove(
    user_root: &Path,
    name: &str,
    notify: &impl Notify,
) -> CliResult<Vec<CliToolEntry>> {
    mutate(user_root, notify, |entries| {
        let before = entries.len();
        entries.retain(|e| e.name != name);
        if entries.len() == before {
            return Err(CliError::not_found(name));
        }
        Ok(events::payload(name, 0, 0, 1))
    })
    .await
}

/// 重新检测一个（`name`）或全部（`None`）已登记条目。
pub async fn redetect(
    user_root: &Path,
    name: Option<&str>,
    notify: &impl Notify,
) -> CliResult<Vec<CliToolEntry>> {
    let snapshot = store::load(user_root)?;
    let targets: Vec<Target> = snapshot
        .iter()
        .filter(|e| name.is_none_or(|n| e.name == n))
        .map(target_of)
        .collect();
    if let Some(n) = name {
        if targets.is_empty() {
            return Err(CliError::not_found(n));
        }
    }
    let detections = detect::detect_all(targets, user_root).await;
    let now = now_ms();
    mutate(user_root, notify, |entries| {
        let mut changed = 0;
        for (target, detection) in detections {
            let entry = store::find_mut(entries, &target)?;
            changed += usize::from(apply_detection(entry, detection, now));
        }
        Ok(events::payload(name.unwrap_or(CATALOG_ALL), 0, changed, 0))
    })
    .await
}
