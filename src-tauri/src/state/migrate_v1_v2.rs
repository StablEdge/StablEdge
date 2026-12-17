//! v1 扁平 conversations 布局到当前容器布局的一次性迁移。
//!
//! 迁移逻辑从 `initialize.rs` 抽出，避免 setup 编排重新膨胀成次级巨石。

use std::path::{Path, PathBuf};

/// **P4 收尾评审修正**：旧版（v1）`<config_dir>/data/conversations/` 扁平布局
/// → 当前 `<user_root>/conversations/<id>/` 容器布局的一次性迁移。
///
/// **不变量（评审第 5 轮收紧）**：
///
/// - **不**让单个 IO/解析失败把整个启动拒绝在门外——绝大多数全新装机用户
///   走这里都是 0 命中；旧用户里又只是少数文件迁移，让一台磁盘故障的设备
///   永远开不了应用是过激反应。
/// - **但**任何 IO/JSON 错误必须**显式 `tracing::warn!`** 并计入 `failures`。
/// - **只在 `failures == 0` 时才写 `.migrated_v2` marker**，否则下次启动重试。
/// - **artifact 级幂等**：每个产物（meta.json / segments.json /
///   out/manifest.json）缺失才补，部分迁移失败可在下次启动续写。
///
/// 退役：最早 0.5.0 移出启动路径，改由数据恢复工具按需触发。
pub(super) fn migrate_legacy_to_container(
    config_dir: &Path,
    user_root: &Path,
    conversations_dir: &Path,
) {
    let marker = user_root.join(".migrated_v2");
    if marker.exists() {
        return;
    }

    // Legacy paths. `"conversations"` 是旧版本固定段名，不能复用当前
    // `paths::CONVERSATIONS`，否则未来新协议改名时会误改历史迁移入口。
    let old_data_dir = config_dir.join("data");
    let old_conversations = old_data_dir.join("conversations");
    let old_threads_json = old_conversations.join("threads.json");
    let old_config_path = config_dir.join("user_config.json");

    let mut migrated_count = 0u32;
    let mut failures = 0u32;
    let mut last_failure: Option<String> = None;

    let mut record_failure = |op: &str, err: String| {
        tracing::warn!("legacy migration: {} failed: {}", op, err);
        failures += 1;
        last_failure = Some(format!("{}: {}", op, err));
    };

    let old_mydata: Option<PathBuf> = if old_config_path.exists() {
        match std::fs::read_to_string(&old_config_path) {
            Ok(c) => match serde_json::from_str::<serde_json::Value>(&c) {
                Ok(v) => v
                    .get("mydata_path")
                    .and_then(|v| v.as_str())
                    .map(PathBuf::from),
                Err(e) => {
                    record_failure(
                        &format!("parse({})", old_config_path.display()),
                        e.to_string(),
                    );
                    None
                }
            },
            Err(e) => {
                record_failure(
                    &format!("read({})", old_config_path.display()),
                    e.to_string(),
                );
                None
            }
        }
    } else {
        None
    };

    if old_threads_json.exists() {
        let raw = match std::fs::read_to_string(&old_threads_json) {
            Ok(s) => s,
            Err(e) => {
                record_failure(
                    &format!("read({})", old_threads_json.display()),
                    e.to_string(),
                );
                String::new()
            }
        };

        let threads: Vec<serde_json::Value> = if raw.is_empty() {
            Vec::new()
        } else {
            match serde_json::from_str(&raw) {
                Ok(v) => v,
                Err(e) => {
                    record_failure(
                        &format!("parse({})", old_threads_json.display()),
                        e.to_string(),
                    );
                    Vec::new()
                }
            }
        };

        let mut index_entries: Vec<serde_json::Value> = Vec::new();
        let mut any_artifact_written = false;

        for thread in &threads {
            let id = match thread.get("id").and_then(|v| v.as_str()) {
                Some(id) => id,
                None => continue,
            };

            let thread_dir = conversations_dir.join(id);

            if let Err(e) = std::fs::create_dir_all(thread_dir.join("in")) {
                record_failure(
                    &format!("mkdir({}/in)", thread_dir.display()),
                    e.to_string(),
                );
            }
            if let Err(e) = std::fs::create_dir_all(thread_dir.join("out")) {
                record_failure(
                    &format!("mkdir({}/out)", thread_dir.display()),
                    e.to_string(),
                );
            }

            let mut wrote_for_this_thread = false;

            let meta_path = thread_dir.join("meta.json");
            if !meta_path.exists() {
                match serde_json::to_string_pretty(thread) {
                    Ok(meta_str) => {
                        if let Err(e) = std::fs::write(&meta_path, &meta_str) {
                            record_failure(
                                &format!("write({})", meta_path.display()),
                                e.to_string(),
                            );
                        } else {
                            wrote_for_this_thread = true;
                        }
                    }
                    Err(e) => record_failure(&format!("serialize-thread({})", id), e.to_string()),
                }
            }

            let segments_path = thread_dir.join("segments.json");
            let old_msg = old_conversations.join(format!("{}.json", id));
            if !segments_path.exists() && old_msg.exists() {
                if let Err(e) = std::fs::copy(&old_msg, &segments_path) {
                    record_failure(
                        &format!("copy({} -> {})", old_msg.display(), segments_path.display()),
                        e.to_string(),
                    );
                } else {
                    wrote_for_this_thread = true;
                }
            }

            let manifest_path = thread_dir.join("out").join("manifest.json");
            let old_outputs = old_conversations.join(format!("{}_outputs.json", id));
            if !manifest_path.exists() && old_outputs.exists() {
                if let Err(e) = std::fs::copy(&old_outputs, &manifest_path) {
                    record_failure(
                        &format!(
                            "copy({} -> {})",
                            old_outputs.display(),
                            manifest_path.display()
                        ),
                        e.to_string(),
                    );
                } else {
                    wrote_for_this_thread = true;
                }
            }

            index_entries.push(thread.clone());
            if wrote_for_this_thread {
                migrated_count += 1;
                any_artifact_written = true;
            }
        }

        let index_path = conversations_dir.join("index.json");
        if !index_entries.is_empty() && (any_artifact_written || !index_path.exists()) {
            match serde_json::to_string_pretty(&index_entries) {
                Ok(idx_str) => {
                    if let Err(e) = std::fs::write(&index_path, &idx_str) {
                        record_failure(&format!("write({})", index_path.display()), e.to_string());
                    }
                }
                Err(e) => record_failure("serialize-index", e.to_string()),
            }
        }

        let old_temp_json = old_conversations.join("temp_files.json");
        if old_temp_json.exists() {
            match std::fs::read_to_string(&old_temp_json) {
                Ok(raw) => {
                    let temps: Vec<serde_json::Value> = match serde_json::from_str(&raw) {
                        Ok(v) => v,
                        Err(e) => {
                            record_failure(
                                &format!("parse({})", old_temp_json.display()),
                                e.to_string(),
                            );
                            Vec::new()
                        }
                    };
                    for t in &temps {
                        let tid = t.get("thread_id").and_then(|v| v.as_str()).unwrap_or("");
                        let stored = t.get("stored_path").and_then(|v| v.as_str()).unwrap_or("");
                        let name = t.get("stored_name").and_then(|v| v.as_str()).unwrap_or("");
                        if tid.is_empty() || stored.is_empty() || name.is_empty() {
                            continue;
                        }

                        let src = PathBuf::from(stored);
                        if !src.exists() {
                            continue;
                        }

                        let in_dir = conversations_dir.join(tid).join("in");
                        if let Err(e) = std::fs::create_dir_all(&in_dir) {
                            record_failure(&format!("mkdir({})", in_dir.display()), e.to_string());
                            continue;
                        }
                        if let Err(e) = std::fs::copy(&src, in_dir.join(name)) {
                            record_failure(
                                &format!(
                                    "copy-temp({} -> {}/{})",
                                    src.display(),
                                    in_dir.display(),
                                    name
                                ),
                                e.to_string(),
                            );
                        }
                    }
                }
                Err(e) => {
                    record_failure(&format!("read({})", old_temp_json.display()), e.to_string())
                }
            }
        }
    }

    if let Some(ref mydata) = old_mydata {
        let agent_create = mydata.join("agent_create");
        if agent_create.exists() {
            tracing::info!(
                "Legacy agent_create dir found at {}",
                agent_create.display()
            );
        }
    }

    if old_config_path.exists() {
        let prefs_path = user_root.join("preferences.json");
        if !prefs_path.exists() {
            match std::fs::read_to_string(&old_config_path) {
                Ok(raw) => match serde_json::from_str::<serde_json::Value>(&raw) {
                    Ok(old) => {
                        let kb = old
                            .get("knowledge_base_path")
                            .and_then(|v| v.as_str())
                            .map(PathBuf::from)
                            .unwrap_or_else(|| {
                                crate::security::UserConfig::default_kb_path(user_root)
                            });
                        let scope_str = old
                            .get("access_scope")
                            .and_then(|v| v.as_str())
                            .unwrap_or("restricted");
                        let setup = old
                            .get("setup_completed")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);

                        let new_prefs = crate::security::UserConfig {
                            knowledge_base_path: kb,
                            access_scope: if scope_str == "full" {
                                crate::security::user_config::AccessScope::Full
                            } else {
                                crate::security::user_config::AccessScope::Restricted
                            },
                            setup_completed: setup,
                            ..crate::security::UserConfig::default_config(user_root)
                        };
                        if let Err(e) = new_prefs.save(user_root) {
                            record_failure("save(preferences.json)", e.to_string());
                        }
                    }
                    Err(e) => record_failure(
                        &format!("parse({})", old_config_path.display()),
                        e.to_string(),
                    ),
                },
                Err(e) => record_failure(
                    &format!("read({})", old_config_path.display()),
                    e.to_string(),
                ),
            }
        }
    }

    let old_skills = old_data_dir.join("skills.json");
    let new_skills = user_root.join("skills.json");
    if old_skills.exists() && !new_skills.exists() {
        if let Err(e) = std::fs::copy(&old_skills, &new_skills) {
            record_failure(
                &format!("copy({} -> {})", old_skills.display(), new_skills.display()),
                e.to_string(),
            );
        }
    }

    #[allow(clippy::drop_non_drop)]
    drop(record_failure);

    let status_path = user_root.join(".migration_v2_status");
    if failures == 0 {
        match std::fs::write(&marker, format!("migrated {} threads", migrated_count)) {
            Ok(()) => {
                let _ = std::fs::remove_file(&status_path);
                if migrated_count > 0 {
                    tracing::info!(
                        "Legacy → container migration complete: {} threads migrated, marker written",
                        migrated_count
                    );
                }
            }
            Err(e) => {
                tracing::warn!(
                    "legacy migration: write marker({}) failed: {}",
                    marker.display(),
                    e
                );
                failures += 1;
                last_failure = Some(format!("write marker({}): {}", marker.display(), e));
            }
        }
    }

    if failures > 0 {
        let status_body = format!(
            "failures={} migrated_threads={} last_error={}\n",
            failures,
            migrated_count,
            last_failure.as_deref().unwrap_or("(unknown)"),
        );
        let _ = std::fs::write(&status_path, &status_body);
        tracing::warn!(
            "Legacy → container migration deferred: {} failure(s), {} thread(s) migrated this round; \
             marker NOT written, will retry on next startup. status file: {}",
            failures,
            migrated_count,
            status_path.display()
        );
    }
}

#[cfg(test)]
#[path = "migrate_v1_v2_tests.rs"]
mod tests;
