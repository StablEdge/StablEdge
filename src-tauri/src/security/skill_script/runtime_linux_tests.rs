//! Linux 上内置运行时的目录形状：解释器在 `<资源>/<运行时>/bin/` 下。这里验证交给沙箱的
//! 运行时根、可执行根和环境变量按这个形状取。

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;

use super::{resolve_command, RuntimeCommand};
use crate::runtime_bin::{node_exe, python_exe, tsx_entry};
use crate::security::sandbox::RuntimeKind;

const SYSTEM_BIN: &str = "/usr/bin";
const SYSTEM_BASH: &str = "/usr/bin/bash";

/// 一个假的资源目录（里面的解释器只是占位文件）加一个放脚本的工作目录。
struct Fixture {
    resources: TempDir,
    work: TempDir,
}

impl Fixture {
    fn new() -> Self {
        let fixture = Self {
            resources: tempfile::tempdir().expect("tempdir"),
            work: tempfile::tempdir().expect("tempdir"),
        };
        for path in [
            python_exe(fixture.resources.path()),
            node_exe(fixture.resources.path()),
            tsx_entry(fixture.resources.path()),
        ] {
            fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
            fs::write(&path, b"fixture").expect("write");
        }
        fixture
    }

    fn resource(&self, relative: &str) -> PathBuf {
        self.resources.path().join(relative)
    }

    fn temp(&self) -> &Path {
        self.work.path()
    }

    fn resolve(&self, script_name: &str) -> RuntimeCommand {
        let script = self.work.path().join(script_name);
        fs::write(&script, "").expect("write script");
        let work = self.work.path();
        match resolve_command(self.resources.path(), &script, &[], work, self.temp()) {
            Ok(resolved) => resolved,
            Err(_) => panic!("resolve_command failed for {script_name}"),
        }
    }
}

fn env_value<'a>(resolved: &'a RuntimeCommand, name: &str) -> Option<&'a OsStr> {
    let env = &resolved.command.env;
    let found = env
        .iter()
        .find(|(key, _)| key.as_os_str() == OsStr::new(name));
    found.map(|(_, value)| value.as_os_str())
}

#[test]
fn python_home_is_the_directory_above_bin() {
    let fixture = Fixture::new();
    let resolved = fixture.resolve("run.py");
    let home = fixture.resource("python");

    assert_eq!(resolved.kind, RuntimeKind::Python);
    assert_eq!(resolved.command.program, home.join("bin/python3"));
    assert_eq!(resolved.runtime_root, home);
    assert_eq!(resolved.executable_roots, vec![home.clone()]);
    assert_eq!(env_value(&resolved, "PYTHONHOME"), Some(home.as_os_str()));
    let bin = home.join("bin");
    assert_eq!(env_value(&resolved, "PATH"), Some(bin.as_os_str()));
}

#[test]
fn node_gets_its_whole_install_directory() {
    let fixture = Fixture::new();
    let resolved = fixture.resolve("run.mjs");
    let home = fixture.resource("node");

    assert_eq!(resolved.kind, RuntimeKind::Node);
    assert_eq!(resolved.runtime_root, home);
    assert_eq!(resolved.executable_roots, vec![home.clone()]);
    let bin = home.join("bin");
    assert_eq!(env_value(&resolved, "PATH"), Some(bin.as_os_str()));
    assert_eq!(env_value(&resolved, "PYTHONHOME"), None);
}

#[test]
fn typescript_gets_both_the_tsx_root_and_the_node_directory() {
    let fixture = Fixture::new();
    let resolved = fixture.resolve("run.ts");
    let tsx_root = fixture.resource("skill-runtime");
    let node_home = fixture.resource("node");

    assert_eq!(resolved.kind, RuntimeKind::TypeScript);
    assert_eq!(resolved.command.program, node_home.join("bin/node"));
    assert_eq!(resolved.runtime_root, tsx_root);
    assert_eq!(resolved.executable_roots, vec![tsx_root, node_home.clone()]);
    let bin = node_home.join("bin");
    assert_eq!(env_value(&resolved, "PATH"), Some(bin.as_os_str()));
}

#[test]
fn bash_uses_the_system_bash_and_its_directory() {
    let fixture = Fixture::new();
    let resolved = fixture.resolve("run.sh");

    assert_eq!(resolved.kind, RuntimeKind::Bash);
    assert_eq!(resolved.command.program, Path::new(SYSTEM_BASH));
    assert_eq!(resolved.runtime_root, Path::new(SYSTEM_BIN));
    assert_eq!(resolved.executable_roots, vec![PathBuf::from(SYSTEM_BIN)]);
    assert_eq!(env_value(&resolved, "PATH"), Some(OsStr::new(SYSTEM_BIN)));
}

#[test]
fn temp_directory_is_also_given_as_tmpdir() {
    let fixture = Fixture::new();
    for script in ["run.py", "run.mjs", "run.ts", "run.sh"] {
        let resolved = fixture.resolve(script);
        let temp = Some(fixture.temp().as_os_str());
        assert_eq!(env_value(&resolved, "TMPDIR"), temp, "{script}");
        assert_eq!(env_value(&resolved, "HOME"), temp, "{script}");
    }
}
