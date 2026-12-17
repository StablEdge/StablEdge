use super::merge::{fresh_row, merge_with_existing, MergeInput};
use super::store::{
    get_skill_by_name, get_skill_by_source_path, next_skill_id, open_skill_conn, write_skill_row,
};
use super::SkillRow;
use crate::storage::db::busy::immediate_with_retry;
use rusqlite::{Connection, Transaction};
use std::path::{Path, PathBuf};

/// [`upsert_skill_outcome`] 的结果：合并后的最终行 + 这次是否真的写了库。
#[derive(Debug, Clone)]
pub struct UpsertOutcome {
    pub row: SkillRow,
    /// `false` = 合并结果与库内行完全一致，未发生任何写入。
    pub written: bool,
}

/// 计算整个 skill 目录内容的 sha256（十六进制小写）。
///
/// 对目录内所有普通文件按"相对路径 + 内容"排序后逐个喂入哈希，保证结果与
/// 文件遍历顺序无关、仅由内容与结构决定。目录不存在 / 为空 / 读取失败时返回
/// 空串（调用方据此保留旧 hash，不误报差异）。文件内容按固定缓冲流式喂入（Q-75），
/// 内存占用与单文件大小无关；喂入的字节序列与整读版完全相同。
pub fn compute_dir_hash(source_path: &str) -> String {
    use sha2::{Digest, Sha256};
    if source_path.is_empty() {
        return String::new();
    }
    let root = Path::new(source_path);
    if !root.is_dir() {
        return String::new();
    }
    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let read = match std::fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => return String::new(),
        };
        for entry in read.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.is_file() {
                entries.push((dir_hash_rel(root, &path), path));
            }
        }
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hasher = Sha256::new();
    for (rel, path) in &entries {
        let streamed = std::fs::File::open(path)
            .and_then(|mut file| update_dir_hash_stream(&mut hasher, rel, &mut file));
        if streamed.is_err() {
            return String::new();
        }
    }
    format!("{:x}", hasher.finalize())
}

/// [`compute_dir_hash`] 中文件的相对路径键（`/` 分隔）；按它排序后喂入哈希。
pub(crate) fn dir_hash_rel(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 整读版喂入，只作流式版的对照基准保留在测试里（Q-87 起运行快照也走流式）。
#[cfg(test)]
pub(crate) fn update_dir_hash(hasher: &mut sha2::Sha256, rel: &str, content: &[u8]) {
    use sha2::Digest;
    hasher.update(rel.as_bytes());
    hasher.update([0u8]);
    hasher.update(content);
    hasher.update([0u8]);
}

/// 向目录哈希喂入一个文件，内容从 `reader` 分块读入；调用方必须按 [`dir_hash_rel`]
/// 升序逐个调用，结果才与 [`compute_dir_hash`] 一致（Python `loader.py` 与云端同口径）。
/// 喂入的字节序列与整读版 `update_dir_hash` 一致。
pub(crate) fn update_dir_hash_stream<R: std::io::Read + ?Sized>(
    hasher: &mut sha2::Sha256,
    rel: &str,
    reader: &mut R,
) -> std::io::Result<()> {
    use sha2::Digest;
    hasher.update(rel.as_bytes());
    hasher.update([0u8]);
    crate::security::stream_digest::feed_reader(reader, hasher)?;
    hasher.update([0u8]);
    Ok(())
}

/// Upsert a skill into `skill_registry`（`skill_sync_*` / marketplace 也走这里）。
///
/// **本地字段保留纪律**：同名行已存在时，`id` / `uuid` / `custom_name` / `enabled` /
/// `created_at` / `installed_at` / `use_count` / `last_used_at` 一律沿用旧值——这些是本地
/// 生命周期 / 用户设置 / 统计字段，不能被远端 / sidecar 同步覆盖（否则每次
/// 同步都会把使用计数、自定义名清零、把安装时间刷成"现在"）。首次录入时分配 `id`
/// （现有最大 +1）、生成 `uuid`、写 `created_at`。
///
/// `dir_hash` 优先按 `source_path` 重算（宿主权威）；宿主读不到目录时回退
/// 到传入行的 `dir_hash`（sidecar 侧算好的值）。内容变化则刷新
/// `updated_at`。返回合并后的最终行，供命令层回传前端。
pub fn upsert_skill(user_root: &Path, new_skill: SkillRow) -> Result<SkillRow, String> {
    upsert_skill_outcome(user_root, new_skill).map(|outcome| outcome.row)
}

/// 同 [`upsert_skill`]，并报告是否真的写了库。
///
/// 锁纪律：目录 hash（文件 IO）在事务外算好；"读旧行 → 合并 → 比对 → 写入"放在一个
/// IMMEDIATE 短事务里（避免 DEFERRED 先读后写在 WAL 下撞 `SQLITE_BUSY_SNAPSHOT`），
/// 锁争用时整体退避重做。合并结果与旧行完全一致时不发任何写语句——事务只读即提交，
/// 不产生 WAL 帧、不推进 `data_version`。
pub fn upsert_skill_outcome(
    user_root: &Path,
    new_skill: SkillRow,
) -> Result<UpsertOutcome, String> {
    let conn = open_skill_conn(user_root)?;
    upsert_skill_on(&conn, user_root, new_skill)
}

/// 同 [`upsert_skill_outcome`]，复用调用方已打开的连接（批量同步时一轮只开一次库）。
/// `conn` 必须来自 [`open_skill_conn`]。
pub fn upsert_skill_on(
    conn: &Connection,
    user_root: &Path,
    new_skill: SkillRow,
) -> Result<UpsertOutcome, String> {
    let now = chrono::Utc::now().timestamp_millis();
    // 宿主读得到 `source_path` 就用宿主算的内容 hash（权威）；读不到时
    // （打包后 embedded builtin 落在 sidecar bundle 内、宿主进程无法访问）
    // 回退到调用方传入的 `dir_hash`——当前仅 `pull_sidecar_skills_to_db`
    // 会带 sidecar 侧算好的非空值，其余 upsert 路径传空即无回退，行为不变。
    let host_hash = compute_dir_hash(&new_skill.source_path);
    let dir_hash = if host_hash.is_empty() {
        new_skill.dir_hash.clone()
    } else {
        host_hash
    };
    immediate_with_retry(conn, |tx| {
        let input = MergeInput {
            user_root,
            dir_hash: dir_hash.clone(),
            now,
            next_id: 0,
        };
        merge_and_write(tx, new_skill.clone(), input)
    })
    .map_err(|e| format!("upsert skill '{}': {e}", new_skill.name))
}

fn merge_and_write(
    tx: &Transaction<'_>,
    new_skill: SkillRow,
    mut input: MergeInput<'_>,
) -> rusqlite::Result<UpsertOutcome> {
    // 先按名字找；找不到再按目录找——同目录改了 `name:` 视为重命名，沿用旧行的本地身份
    // （`uuid` 是企业清单登记的 `client_skill_uuid`，丢了就等于"原件已删"）。
    let mut renamed_from: Option<String> = None;
    let existing = match get_skill_by_name(tx, &new_skill.name)? {
        Some(existing) => Some(existing),
        None => {
            let by_path = get_skill_by_source_path(tx, &new_skill.source_path)?;
            if let Some(previous) = by_path.as_ref() {
                renamed_from = Some(previous.name.clone());
            }
            by_path
        }
    };
    if !matches!(existing.as_ref(), Some(row) if row.id > 0) {
        input.next_id = next_skill_id(tx)?;
    }
    let merged = match existing.as_ref() {
        Some(existing) => merge_with_existing(new_skill, existing, &input),
        None => fresh_row(new_skill, &input),
    };
    if renamed_from.is_none() && existing.as_ref() == Some(&merged) {
        return Ok(UpsertOutcome {
            row: merged,
            written: false,
        });
    }
    // 重命名：主键是 `name`，`INSERT OR REPLACE` 不会覆盖旧名字那行，得先删（同一事务内）。
    if let Some(old_name) = renamed_from.as_deref() {
        tx.execute(
            "DELETE FROM skill_registry WHERE name = ?1",
            rusqlite::params![old_name],
        )?;
    }
    write_skill_row(tx, &merged, false)?;
    Ok(UpsertOutcome {
        row: merged,
        written: true,
    })
}

#[cfg(test)]
mod stream_tests {
    use super::{update_dir_hash, update_dir_hash_stream};
    use crate::security::stream_digest::STREAM_BUFFER_BYTES;
    use sha2::{Digest, Sha256};

    #[test]
    fn streamed_feed_matches_whole_buffer_feed() {
        let content: Vec<u8> = (0..STREAM_BUFFER_BYTES * 2 + 3)
            .map(|index| (index % 253) as u8)
            .collect();
        let mut whole = Sha256::new();
        update_dir_hash(&mut whole, "FAKE-1/a.md", &content);
        let mut streamed = Sha256::new();
        update_dir_hash_stream(&mut streamed, "FAKE-1/a.md", &mut content.as_slice())
            .expect("stream");
        assert_eq!(whole.finalize(), streamed.finalize());
    }
}
