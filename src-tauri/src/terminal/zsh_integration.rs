//! macOS 用户终端改用 zsh（系统默认 shell）。agent 终端仍是 bash + `bash-integration.sh`。
//!
//! 做法同 VS Code：把 `ZDOTDIR` 指到宿主生成的临时目录，里面的 `.zshenv` / `.zprofile` /
//! `.zshrc` 先切回用户自己的 ZDOTDIR 加载用户配置，`.zshrc` 末尾再追加
//! `resources/terminal/zsh-integration.zsh`（命令结束标记、历史预加载、静默切目录），
//! 最后把 `ZDOTDIR` 还给用户，之后 zsh 读的 `.zlogin` 与子进程看到的都是用户自己的。
//!
//! 脚本编进二进制（`include_str!`），不依赖 bundle 资源目录里的点文件；临时目录名带内容
//! 哈希，正式版 / 内部版 / 新旧版本同时运行互不覆盖。

use crate::security::error::SecurityError;
use portable_pty::CommandBuilder;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

/// zsh 绝对路径：macOS 自带，不受 PATH 影响。
pub(super) const ZSH_PATH: &str = "/bin/zsh";

const ENV_ZDOTDIR: &str = "ZDOTDIR";
/// 宿主生成的临时 ZDOTDIR。
const ENV_OWN_ZDOTDIR: &str = "STABLEDGE_ZDOTDIR";
/// 用户原本的 ZDOTDIR（原本没设时不设此变量，结束时也 unset ZDOTDIR）。
const ENV_USER_ZDOTDIR: &str = "STABLEDGE_USER_ZDOTDIR";

const INTEGRATION: &str = include_str!("../../resources/terminal/zsh-integration.zsh");

/// 切到用户 ZDOTDIR / 切回宿主 ZDOTDIR 的两个函数，`.zshenv` 定义、后两个文件复用。
const ZSHENV: &str = r#"__stabledge_use_user_zdotdir() {
  if [[ -n "${STABLEDGE_USER_ZDOTDIR+set}" ]]; then
    ZDOTDIR="$STABLEDGE_USER_ZDOTDIR"
  else
    unset ZDOTDIR
  fi
}
__stabledge_use_own_zdotdir() {
  # 用户配置里自己设了 ZDOTDIR（常见：~/.zshenv 里 ZDOTDIR=~/.config/zsh），记下来。
  [[ -n "${ZDOTDIR+set}" ]] && export STABLEDGE_USER_ZDOTDIR="$ZDOTDIR"
  ZDOTDIR="$STABLEDGE_ZDOTDIR"
}
__stabledge_use_user_zdotdir
[[ -f "${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "${ZDOTDIR:-$HOME}/.zshenv"
__stabledge_use_own_zdotdir
"#;

const ZPROFILE: &str = r#"__stabledge_use_user_zdotdir
[[ -f "${ZDOTDIR:-$HOME}/.zprofile" ]] && builtin source "${ZDOTDIR:-$HOME}/.zprofile"
__stabledge_use_own_zdotdir
"#;

/// `/etc/zshrc` 在本文件之前按宿主 ZDOTDIR 设了 HISTFILE，改回用户目录，否则历史写进临时目录。
const ZSHRC_HEAD: &str = r#"__stabledge_use_user_zdotdir
if [[ -z "$HISTFILE" || "$HISTFILE" == "$STABLEDGE_ZDOTDIR"/* ]]; then
  HISTFILE="${ZDOTDIR:-$HOME}/.zsh_history"
fi
[[ -f "${ZDOTDIR:-$HOME}/.zshrc" ]] && builtin source "${ZDOTDIR:-$HOME}/.zshrc"
[[ -n "${ZDOTDIR+set}" ]] && STABLEDGE_USER_ZDOTDIR="$ZDOTDIR"
__stabledge_use_user_zdotdir
unset STABLEDGE_USER_ZDOTDIR STABLEDGE_ZDOTDIR
unfunction __stabledge_use_user_zdotdir __stabledge_use_own_zdotdir 2>/dev/null
"#;

/// 用户终端 argv：登录交互 shell（读 /etc/zprofile 的 path_helper，PATH 与系统终端一致）。
pub(super) fn argv() -> Vec<String> {
    vec![ZSH_PATH.into(), "-l".into(), "-i".into()]
}

/// 写好临时 ZDOTDIR 并把相关环境变量设到 `cmd` 上。
pub(super) fn apply_env(cmd: &mut CommandBuilder) -> Result<(), SecurityError> {
    let dir = ensure_zdotdir(&std::env::temp_dir())?;
    match std::env::var_os(ENV_ZDOTDIR).filter(|v| !v.is_empty()) {
        Some(user) => cmd.env(ENV_USER_ZDOTDIR, user),
        None => cmd.env_remove(ENV_USER_ZDOTDIR),
    }
    cmd.env(ENV_OWN_ZDOTDIR, dir.as_os_str());
    cmd.env(ENV_ZDOTDIR, dir.as_os_str());
    Ok(())
}

fn zdotdir_files() -> [(&'static str, String); 3] {
    [
        (".zshenv", ZSHENV.to_string()),
        (".zprofile", ZPROFILE.to_string()),
        (".zshrc", format!("{ZSHRC_HEAD}\n{INTEGRATION}")),
    ]
}

fn ensure_zdotdir(temp_root: &Path) -> Result<PathBuf, SecurityError> {
    let files = zdotdir_files();
    let mut hasher = DefaultHasher::new();
    files.hash(&mut hasher);
    let dir = temp_root.join(format!("stabledge-zsh-{:016x}", hasher.finish()));
    let io_err =
        |e: std::io::Error| SecurityError::Validation(format!("prepare zsh integration: {e}"));
    std::fs::create_dir_all(&dir).map_err(io_err)?;
    for (name, content) in &files {
        let path = dir.join(name);
        if std::fs::read_to_string(&path).ok().as_deref() == Some(content.as_str()) {
            continue;
        }
        // 先写临时文件再 rename：并发起多个终端时不会读到半截文件。
        let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
        std::fs::write(&tmp, content).map_err(io_err)?;
        std::fs::rename(&tmp, &path).map_err(io_err)?;
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    #[test]
    fn ensure_zdotdir_writes_all_files_idempotently() {
        let tmp = tempfile::tempdir().unwrap();
        let a = ensure_zdotdir(tmp.path()).unwrap();
        let b = ensure_zdotdir(tmp.path()).unwrap();
        assert_eq!(a, b);
        for name in [".zshenv", ".zprofile", ".zshrc"] {
            assert!(a.join(name).is_file(), "{name} missing");
        }
        assert!(std::fs::read_to_string(a.join(".zshrc"))
            .unwrap()
            .contains("__stabledge_precmd"));
    }

    /// 真起一个交互 zsh：用户 .zshrc 被加载、切到指定目录、命令后发 E/D 标记、HISTFILE 落在用户目录。
    #[test]
    fn interactive_zsh_loads_user_rc_and_emits_markers() {
        if !Path::new(ZSH_PATH).exists() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let work = tmp.path().join("work");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(home.join(".zshrc"), "export STABLEDGE_TEST_RC=loaded\n").unwrap();
        let own = ensure_zdotdir(&tmp.path().join("t")).unwrap();

        let mut cmd = Command::new(ZSH_PATH);
        // 脱离控制终端：在 pty 里跑 cargo test（release.mjs、IDE 终端）时，交互 zsh 会从
        // /dev/tty 读命令而不是管道 stdin，测试永远等不到 exit。
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // SAFETY: setsid 是 async-signal-safe，fork 后、exec 前调用安全。
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setsid() == -1 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
        let mut child = cmd
            .arg("-i")
            .env_clear()
            .env("HOME", &home)
            .env("PATH", "/usr/bin:/bin")
            .env("TERM", "dumb")
            .env(ENV_ZDOTDIR, &own)
            .env(ENV_OWN_ZDOTDIR, &own)
            .env("STABLEDGE_TERMINAL_CWD", &work)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"echo \"rc=$STABLEDGE_TEST_RC pwd=$PWD zd=${ZDOTDIR-unset} hf=$HISTFILE\"\nfalse\nexit\n")
            .unwrap();
        let mut out = String::new();
        child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut out)
            .unwrap();
        child.wait().unwrap();

        assert!(out.contains("rc=loaded"), "user .zshrc not loaded: {out}");
        let work_real = std::fs::canonicalize(&work).unwrap();
        assert!(
            out.contains(&format!("pwd={}", work.display()))
                || out.contains(&format!("pwd={}", work_real.display())),
            "cwd not applied: {out}"
        );
        assert!(out.contains("zd=unset"), "ZDOTDIR not restored: {out}");
        assert!(
            out.contains(&format!("hf={}/.zsh_history", home.display())),
            "HISTFILE not in user dir: {out}"
        );
        let echo_b64 = STANDARD
            .encode("echo \"rc=$STABLEDGE_TEST_RC pwd=$PWD zd=${ZDOTDIR-unset} hf=$HISTFILE\"");
        assert!(
            out.contains(&format!("\x1b]633;E;stabledge;{echo_b64}\x07")),
            "E marker missing: {out:?}"
        );
        assert!(
            out.contains("\x1b]633;D;stabledge;0\x07"),
            "D;0 missing: {out:?}"
        );
        assert!(
            out.contains("\x1b]633;D;stabledge;1\x07"),
            "D;1 missing: {out:?}"
        );
        // 首个提示符不发标记：D 只有两条（echo、false）。
        assert_eq!(out.matches("]633;D;").count(), 2, "{out:?}");
    }
}
