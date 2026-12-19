//! Linux 上给 Worker 包目录里要当程序执行的文件补执行位。
//!
//! 为什么要有这一步：沙箱把包目录只读、可执行地绑进去（`security/sandbox/linux_worker.rs` 的
//! `--rx`），内核要看文件自己的执行位。安装包里带来的文件常常没有这个位（在 Windows 上打的包根本
//! 没有 Unix 权限，zip 里存的是兜底值），于是包里的原生程序在 Linux 上起不来（`EACCES`）。
//!
//! # 谁调用
//!
//! 只有 Worker 包落盘的路调，各调一次，都在解包完、改名进最终位置之前（失败时调用方删暂存目录，
//! 最终位置不会被改坏）：
//!
//! | Worker 文件落盘的路 | 经不经过这里 |
//! |---|---|
//! | 插件新装、升级：zip → 暂存目录 → 版本目录（`plugin/installer.rs` 的 `install_zip_inner`） | 经过 |
//! | 随应用带的首次落地（内置插件，`install_builtin`） | 经过：走的是上面同一个函数 |
//! | 全局 Worker 安装（`global_worker/installer.rs` 的 `install`） | 经过 |
//! | 创作预览：`plugin_install_preview` 只读清单、不落盘；打完包经 `plugin_install` 装的 | 不涉及 / 经过第一条 |
//! | Skill 的两条解包路（`commands/skills/zip_atomic.rs`、`security/skill_install` 的第三方解包） | 不经过：Skill 脚本由解释器执行，不需要执行位。**已知限制**：解包不看 zip 里记的权限（`security/archive_extract` 只拿它认符号链接），所以 Skill 包里带的原生程序装完没有执行位，脚本直接执行它会 `EACCES`；首版不补 |
//! | 插件包里带的 Skill（`plugin/skill.rs`） | 没有可补的：包里 `payload/agent/` 下只许有清单点名的那一个 `.md`（多一个文件就拒装），装的时候把它的内容另写成 Skill 目录里的 `SKILL.md`（新建文件，不是复制，权限不跟过去）。留在包目录里的那一份会被下面的 ELF 扫描看到，但它必须以 `---` 开头，认不成 ELF |
//! | 插件创作时的源码目录 | 不经过：不动用户自己目录里的权限 |
//!
//! # 给谁加
//!
//! - 调用方点名的入口：清单里按可执行文件启动的那些。按清单加，不看文件头（脚本入口也要）。
//! - 包目录下以 ELF 文件头开头的普通文件（含子目录）：只读开头四个字节。
//!
//! # 怎么加
//!
//! 在文件原来的权限上，给「有读权的那几档」补执行位：0644 → 0755、0640 → 0750、0604 → 0705。
//! 不写死覆盖，没有读权的档也不给执行位。已经有执行位的不再发 `chmod`。目录、符号链接和别的
//! 特殊文件不动。
//!
//! 加不上就让安装失败：调用方拿到 `io::Error`，走它现有的失败路径。点名的入口在包里不存在时
//! 跳过（清单和包内容对不对得上由安装路径自己的文件校验负责，这里不另立一套）。
//!
//! 只在 Linux 上编（`security/mod.rs`）。别的平台不动文件权限。

use std::fs::{File, Permissions};
use std::io::{self, Read};
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};

/// ELF 文件头开头的四个字节。
const ELF_MAGIC: [u8; 4] = [0x7f, b'E', b'L', b'F'];

// `PermissionsExt::mode` 里三档的读权和执行权位。
const READ_OWNER: u32 = 0o400;
const EXEC_OWNER: u32 = 0o100;
const READ_GROUP: u32 = 0o040;
const EXEC_GROUP: u32 = 0o010;
const READ_OTHER: u32 = 0o004;
const EXEC_OTHER: u32 = 0o001;

/// 给 `package_dir` 下面要当程序执行的文件补执行位。
///
/// `declared` 是调用方从清单里挑出来的、按可执行文件启动的入口（相对 `package_dir`，用 `/`
/// 分隔）。以 ELF 头开头的文件不用点名，自己会找到。
pub(crate) fn ensure_executable(package_dir: &Path, declared: &[&str]) -> io::Result<()> {
    for entry in declared {
        let path = inside(package_dir, entry)?;
        match add_exec_bit(&path) {
            Ok(()) => {}
            // 清单点了名、包里没有：不在这儿判，安装路径自己的文件校验负责。
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    for path in elf_files(package_dir)? {
        add_exec_bit(&path)?;
    }
    Ok(())
}

/// 把清单里的相对路径接到包目录下面。越出包目录的（绝对路径、带 `..`）不接受。
fn inside(package_dir: &Path, entry: &str) -> io::Result<PathBuf> {
    let relative = Path::new(entry);
    let leaves = relative.is_absolute()
        || relative
            .components()
            .any(|part| matches!(part, Component::ParentDir));
    if leaves {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "worker entry leaves the package directory",
        ));
    }
    Ok(package_dir.join(relative))
}

/// 包目录下所有以 ELF 头开头的普通文件（含子目录；符号链接不跟）。
fn elf_files(package_dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    let mut pending = vec![package_dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let path = entry.path();
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_file() && starts_with_elf(&path)? {
                found.push(path);
            }
        }
    }
    Ok(found)
}

/// 只读开头四个字节看是不是 ELF；比四个字节短的文件不是。
fn starts_with_elf(path: &Path) -> io::Result<bool> {
    let mut head = [0u8; ELF_MAGIC.len()];
    match File::open(path)?.read_exact(&mut head) {
        Ok(()) => Ok(head == ELF_MAGIC),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error),
    }
}

/// 在文件原来的权限上补执行位。不是普通文件（目录、符号链接、设备文件）就不动。
fn add_exec_bit(path: &Path) -> io::Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.file_type().is_file() {
        return Ok(());
    }
    let mode = metadata.permissions().mode();
    let wanted = mode | exec_bits_for(mode);
    if wanted == mode {
        return Ok(());
    }
    std::fs::set_permissions(path, Permissions::from_mode(wanted))
}

/// 有读权的那几档才补执行位。
fn exec_bits_for(mode: u32) -> u32 {
    let mut bits = 0;
    if mode & READ_OWNER != 0 {
        bits |= EXEC_OWNER;
    }
    if mode & READ_GROUP != 0 {
        bits |= EXEC_GROUP;
    }
    if mode & READ_OTHER != 0 {
        bits |= EXEC_OTHER;
    }
    bits
}
