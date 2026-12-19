//! 一次调用在沙箱里看得到的根，和调用临时目录的基目录怎么分开。
//!
//! 基目录下是各次调用的临时目录，同时在跑的调用互相不该看得见。查的是调用方给的根，两边都取解析掉
//! 符号链接后的路径，按分量比较。系统临时目录（Windows、macOS）没有基目录，不查。
//!
//! 可写根（对话的工作区），建目录时查（[`keep_apart`]）：
//! - 就是基目录，或在它里面：不执行。那是把别的调用（或残留）的子目录当成了工作区。
//! - 在基目录上面（本机应用目录、主目录……）：放行。别的调用的临时目录由执行层遮住：基目录和整个
//!   本机应用目录都在要护住的名单里（`sandbox/linux_protected.rs`），落在工作区下面就让启动器遮，
//!   遮不了那次调用不执行。有基目录的只有 Linux（`CallTempHome::for_platform`），所以这里不分平台；
//!   哪天别的平台也用基目录，那个平台的执行层得先有同样的遮法，否则这一向要拒回去。
//!
//! 只读根和可执行根（Skill 快照、运行时、解释器所在的目录），解析出运行时之后查
//! （[`read_roots_apart`]）：就是基目录、在它里面、在它上面，都不执行。这些根是宿主自己定的，不会是
//! 用户的主目录，撞上说明安装位置或数据目录配得不对。
//!
//! 已知限制：Linux 的执行层另外固定绑进沙箱的系统目录（`/usr`、`/etc` 等，见
//! `sandbox/linux_args.rs`）不在这里查。本机应用目录被指到这些目录下面时，脚本读得到别的调用的
//! 临时文件；这些目录普通用户写不了，要管理员特意这样配置才会出现。

use std::io;
use std::path::{Path, PathBuf};

use super::{CallTemp, SkillScriptError};

/// 只读根、可执行根在日志里的叫法。日志不记路径。
pub(super) const ROOT_SKILL: &str = "skill";
pub(super) const ROOT_RUNTIME: &str = "runtime";
pub(super) const ROOT_EXECUTABLE: &str = "executable";

/// 可写根就是基目录或在它里面时拒绝，刚建的子目录随返回一起删掉。可写根在基目录上面时放行，
/// 别的调用的临时目录由执行层遮住（见文件头）。
pub(super) fn keep_apart(
    temp: CallTemp,
    writable_root: &Path,
) -> Result<CallTemp, SkillScriptError> {
    let unresolved = |_: io::Error| SkillScriptError::WorkspaceUnavailable;
    let inside = match temp.private_base() {
        None => false,
        Some(base) => inside_base(base, writable_root).map_err(unresolved)?,
    };
    if inside {
        return Err(SkillScriptError::WorkspaceOverlapsSandboxTemp);
    }
    Ok(temp)
}

/// 只读根、可执行根里有一个和基目录叠在一起，或者解析不出来，就不执行。
///
/// 这些根是宿主自己定的（Skill 快照目录、内置运行时、解释器所在的目录），不是用户选的：撞上说明
/// 安装位置或数据目录配得不对，所以不另设错误码，对外是「脚本没能启动」，原因记在本机日志里
/// （是哪一类根，不带路径）。
pub(super) fn read_roots_apart(
    base: &Path,
    roots: &[(&'static str, PathBuf)],
) -> Result<(), SkillScriptError> {
    for (which, root) in roots {
        match overlaps_base(base, root) {
            Ok(false) => {}
            Ok(true) => {
                tracing::warn!(
                    root = *which,
                    "a read-only root of the script run overlaps the sandbox temp directory"
                );
                return Err(SkillScriptError::Execution);
            }
            Err(error) => {
                tracing::warn!(
                    root = *which,
                    kind = ?error.kind(),
                    "a read-only root of the script run could not be resolved"
                );
                return Err(SkillScriptError::Execution);
            }
        }
    }
    Ok(())
}

/// `root` 是不是基目录本身或在它里面。`base` 已经解析掉符号链接（`private_dir::prepare_base`）；
/// `root` 在这里解析。
fn inside_base(base: &Path, root: &Path) -> io::Result<bool> {
    Ok(root.canonicalize()?.starts_with(base))
}

/// `root` 和基目录是不是叠在一起（就是它、在它里面、在它上面）。解析同 [`inside_base`]。
fn overlaps_base(base: &Path, root: &Path) -> io::Result<bool> {
    let root = root.canonicalize()?;
    Ok(root.starts_with(base) || base.starts_with(&root))
}
