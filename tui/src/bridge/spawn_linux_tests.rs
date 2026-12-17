//! Linux 拉起方式的单测（纯函数；命令只拼不跑）。

use std::ffi::OsStr;
use std::path::Path;
use std::process::Command;

use super::*;

fn args(command: &Command) -> Vec<String> {
    command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn launch_is_setsid_then_host_without_any_wrapper() {
    let mut command = Command::new(SETSID);
    wrap(&mut command, Path::new("host-bin"));
    assert_eq!(command.get_program(), OsStr::new("setsid"));
    assert_eq!(args(&command), ["host-bin"]);
    // 不套私有总线（凭据存放由宿主按钥匙串能不能用自己定），也不套虚拟屏幕（瘦身-10）。
    assert_eq!(command.get_envs().count(), 0);
}

#[test]
fn on_path_finds_files_in_listed_dirs() {
    let dir = std::env::temp_dir().join(format!("stabledge-tui-path-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("tool"), b"").unwrap();
    let path = std::env::join_paths([dir.clone()]).unwrap();
    assert!(on_path("tool", Some(&path)));
    assert!(!on_path("other-tool", Some(&path)));
    assert!(!on_path("tool", None));
    let _ = std::fs::remove_dir_all(&dir);
}
