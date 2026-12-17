//! skills.sh 第三方安装的落盘部分（Q-81 从 `thirdparty.rs` 拆出）：从下载到磁盘的仓库
//! zipball 临时文件里找到请求的 Skill 目录、解到 `user_dir` 下的临时目录、推导目录名并原子
//! 换入 `skills/user/<name>/`。全部是阻塞 IO，命令层经 `remote_archive::run_blocking` 在
//! `spawn_blocking` 里调用 [`install_from_archive`]。
//!
//! 解包上限（Q136-A7）：生产传 [`StagingLimits::THIRDPARTY_REPO`]（单测注入小上限），SKILL.md
//! 发现阶段每个文件最多读单文件上限，选中目录经共享核心 `archive_extract::extract_selected`
//! 落盘，字节按实际写出计；失败时临时目录被删除。

use crate::commands::error::SerializableError;
use crate::commands::skills::types::thirdparty_err;
use crate::commands::skills::zip_atomic::ZipInstallError;
use crate::security::archive_extract::{self, ArchiveExtractError};
use crate::security::skill_install::StagingLimits;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub(super) struct SkillMeta {
    pub(super) name: String,
    pub(super) description: String,
    pub(super) version: String,
}

pub(super) struct ExtractedSkill {
    pub(super) meta: SkillMeta,
    pub(super) dir: PathBuf,
}

/// 换入成功后的结果：`name` 已按 frontmatter → 请求名回退，`dir_name` 是净化后的目录名。
pub(super) struct InstalledSkill {
    pub(super) name: String,
    pub(super) description: String,
    pub(super) version: String,
    pub(super) dir_name: String,
    pub(super) dest: PathBuf,
}

/// 阻塞线程里的整段落盘：建 `user_dir` → 从临时归档解出选中 Skill → 推导目录名 → 原子换入。
/// 每一步的失败沿用改前的 `skill_thirdparty_install.*` 步骤名；包不合规时给 `SKILL_INSTALL_*` 码。
pub(super) fn install_from_archive(
    archive: &Path,
    requested_name: &str,
    user_dir: &Path,
    limits: StagingLimits,
) -> Result<InstalledSkill, SerializableError> {
    std::fs::create_dir_all(user_dir)
        .map_err(|e| thirdparty_err("skill_thirdparty_install.mkdir_user_dir", e))?;
    let extracted =
        extract_skill_from_file(archive, requested_name, user_dir, limits).map_err(|e| {
            e.into_command_error(|m| thirdparty_err("skill_thirdparty_install.extract", m))
        })?;
    let name = if extracted.meta.name.is_empty() {
        requested_name.trim().to_string()
    } else {
        extracted.meta.name.clone()
    };
    let dir_name = sanitize_dir_name(&name);
    if dir_name.is_empty() {
        let _ = std::fs::remove_dir_all(&extracted.dir);
        return Err(thirdparty_err(
            "skill_thirdparty_install.name",
            "无法从 skills.sh 条目推导合法目录名",
        ));
    }
    let dest = user_dir.join(&dir_name);
    if let Err(e) = replace_dir_atomic(&extracted.dir, &dest) {
        let _ = std::fs::remove_dir_all(&extracted.dir);
        return Err(thirdparty_err("skill_thirdparty_install.swap", e));
    }
    Ok(InstalledSkill {
        name,
        description: extracted.meta.description,
        version: extracted.meta.version,
        dir_name,
        dest,
    })
}

/// 从磁盘上的仓库 zipball 里找到 `requested_name` 对应的 Skill 目录并解到 `user_dir`
/// 下的临时目录；经 `BufReader` 流式读文件，大小以打开后的句柄为准。
pub(super) fn extract_skill_from_file(
    archive: &Path,
    requested_name: &str,
    user_dir: &Path,
    limits: StagingLimits,
) -> Result<ExtractedSkill, ZipInstallError> {
    let file = std::fs::File::open(archive).map_err(|e| format!("打开下载临时文件失败: {e}"))?;
    let archive_len = file
        .metadata()
        .map_err(|e| format!("读取下载临时文件大小失败: {e}"))?
        .len();
    let reader = std::io::BufReader::new(file);
    extract_skill(reader, archive_len, requested_name, user_dir, limits)
}

/// 内存字节版本，只给单测用（生产只走 [`extract_skill_from_file`]）。
#[cfg(test)]
pub(super) fn extract_skill_from_zip(
    zip_bytes: &[u8],
    requested_name: &str,
    user_dir: &Path,
    limits: StagingLimits,
) -> Result<ExtractedSkill, ZipInstallError> {
    let reader = std::io::Cursor::new(zip_bytes);
    extract_skill(
        reader,
        zip_bytes.len() as u64,
        requested_name,
        user_dir,
        limits,
    )
}

fn extract_skill<R: Read + Seek>(
    mut reader: R,
    archive_len: u64,
    requested_name: &str,
    user_dir: &Path,
    limits: StagingLimits,
) -> Result<ExtractedSkill, ZipInstallError> {
    if archive_len > limits.max_archive_bytes {
        return Err(ArchiveExtractError::ArchiveTooLarge.into());
    }
    let (prefix, meta) = find_skill(&mut reader, archive_len, requested_name, limits)?;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(ArchiveExtractError::from)?;

    // 目录名含 uuid v4，不会与既有目录撞名，无需预先清理。
    let tmp = user_dir.join(format!(".thirdparty-dl-{}", uuid::Uuid::new_v4()));
    let prefix = if prefix.is_empty() {
        String::new()
    } else {
        format!("{prefix}/")
    };
    archive_extract::extract_selected(
        &mut reader,
        archive_len,
        &tmp,
        &limits.extract_limits(),
        |path| {
            let name = path.to_string_lossy().replace('\\', "/");
            let rel = name.strip_prefix(&prefix)?;
            (!rel.is_empty()).then(|| PathBuf::from(rel))
        },
    )?;

    if !tmp.join("SKILL.md").exists() {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("抽取后的 skill 缺少 SKILL.md".to_string().into());
    }
    Ok(ExtractedSkill { meta, dir: tmp })
}

/// 扫全部条目，取第一个 frontmatter name 或目录名与请求匹配的 `SKILL.md`，返回其父目录前缀；
/// 与拆分前一致，任一 `SKILL.md` 超限或无法解析都整包拒绝。
fn find_skill<R: Read + Seek>(
    reader: &mut R,
    archive_len: u64,
    requested_name: &str,
    limits: StagingLimits,
) -> Result<(String, SkillMeta), ZipInstallError> {
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|_| ArchiveExtractError::InvalidArchive)?;
    let requested = normalize_skill_key(requested_name);
    if requested.is_empty() {
        return Err("skills.sh 条目缺少 skill 名称".to_string().into());
    }

    let mut candidates: Vec<(String, SkillMeta)> = Vec::new();
    for i in 0..archive.len() {
        let mut file = archive
            .by_index(i)
            .map_err(|_| ArchiveExtractError::InvalidArchive)?;
        if file.is_dir() {
            continue;
        }
        let name = match file.enclosed_name() {
            Some(p) => p.to_string_lossy().replace('\\', "/"),
            None => continue,
        };
        if !name.ends_with("/SKILL.md") && name != "SKILL.md" {
            continue;
        }
        let raw = archive_extract::read_entry_limited(
            &mut file,
            archive_len,
            limits.max_single_file_bytes,
            limits.max_compression_ratio,
        )?;
        let content = String::from_utf8(raw).map_err(|e| format!("读取 SKILL.md 失败: {e}"))?;
        let meta = parse_skill_content(&content);
        let parent = name
            .trim_end_matches("/SKILL.md")
            .trim_end_matches("SKILL.md")
            .to_string();
        let dir_key = parent
            .rsplit('/')
            .next()
            .map(normalize_skill_key)
            .unwrap_or_default();
        if normalize_skill_key(&meta.name) == requested || dir_key == requested {
            candidates.push((parent, meta));
        }
    }
    candidates.into_iter().next().ok_or_else(|| {
        format!("仓库中未找到 skills.sh 条目 '{requested_name}' 对应的 SKILL.md").into()
    })
}

fn replace_dir_atomic(src: &Path, dest: &Path) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| format!("dest 无父目录: {:?}", dest))?;
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("dest 文件名非法: {:?}", dest))?;
    let backup = parent.join(format!(".{}.backup", file_name));
    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }
    let dest_existed = dest.exists();
    if dest_existed {
        std::fs::rename(dest, &backup).map_err(|e| format!("备份旧目录失败: {e}"))?;
    }
    if let Err(e) = std::fs::rename(src, dest) {
        if dest_existed && backup.exists() {
            let _ = std::fs::rename(&backup, dest);
        }
        return Err(format!("切换新目录失败: {e}"));
    }
    if backup.exists() {
        let _ = std::fs::remove_dir_all(&backup);
    }
    Ok(())
}

pub(super) fn parse_skill_content(content: &str) -> SkillMeta {
    let mut name = String::new();
    let mut description = String::new();
    let mut version = String::new();
    let mut started = false;
    let mut in_front = false;

    for line in content.lines() {
        let l = line.trim_end();
        if l.trim() == "---" {
            if !started {
                started = true;
                in_front = true;
                continue;
            } else if in_front {
                break;
            }
        }
        if !in_front {
            continue;
        }
        if let Some(v) = l.strip_prefix("name:") {
            name = clean_yaml_value(v);
        } else if let Some(v) = l.strip_prefix("description:") {
            description = clean_yaml_value(v);
        } else if let Some(v) = l.strip_prefix("version:") {
            version = clean_yaml_value(v);
        }
    }

    SkillMeta {
        name,
        description,
        version,
    }
}

fn clean_yaml_value(v: &str) -> String {
    v.trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_string()
}

fn normalize_skill_key(input: &str) -> String {
    input
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

pub(super) fn sanitize_dir_name(name: &str) -> String {
    let mapped: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let cleaned = mapped.trim_matches('.').trim_matches('-').to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        String::new()
    } else {
        cleaned
    }
}

#[cfg(test)]
#[path = "thirdparty_zip_tests.rs"]
mod zip_tests;
