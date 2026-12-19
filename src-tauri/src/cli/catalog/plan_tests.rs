//! 一键安装的参数构造（纯函数，不执行）：npm 锁版本装进应用 prefix、winget 追加 `--version`、
//! `install_env` 原样带上、非 Windows / 不能锁版本的来源拒绝。

use super::constants::WINGET_VERSION_FLAG;
use super::find_cli;
use super::plan::{plan, view};
use super::types::CliCatalogEntry;
use crate::cli::codes::LOCAL_CLI_INSTALL_FAILED;
use crate::cli::install::constants::{
    CLI_INSTALL_RUN_SCRIPTS_DEFAULT, NPM_PREFIX_FLAG, PYTHON_EXE_FILE, SOURCE_NPM, SOURCE_PIP,
    SOURCE_WINGET,
};
use crate::cli::install::dto::InstallSource;
use crate::cli::install::pip_env::PipEnv;
use crate::cli::install::resolve::InstallEnv;
use std::path::{Path, PathBuf};

/// 按 Windows 那份来源清单注入（来源是数据，在哪个系统上跑都一样）。
const SOURCES: &[&str] = &[SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP];

struct Fixture {
    bin: tempfile::TempDir,
    root: tempfile::TempDir,
}

fn touch(dir: &Path, stem: &str, ext: &str) {
    let file = if cfg!(windows) {
        format!("{stem}.{ext}")
    } else {
        stem.to_owned()
    };
    std::fs::write(dir.join(file), b"x").expect("write");
}

impl Fixture {
    fn new() -> Self {
        let bin = tempfile::tempdir().expect("bin");
        touch(bin.path(), "npm", "cmd");
        touch(bin.path(), "winget", "exe");
        Self {
            bin,
            root: tempfile::tempdir().expect("root"),
        }
    }

    fn env(&self) -> InstallEnv {
        InstallEnv {
            sources: SOURCES,
            path_var: Some(self.bin.path().display().to_string()),
            pathext: Some(".EXE;.CMD".to_owned()),
            local_app_data: None,
            bundled_python_dir: None,
            pip: PipEnv::UserSite {
                python_file: PYTHON_EXE_FILE,
            },
            npm_prefix: crate::runtime_bin::npm_global_dir(self.root.path()),
            resource_dir: None,
            run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
            system: None,
        }
    }
}

fn entry(id: &str) -> &'static CliCatalogEntry {
    find_cli(id).expect("catalog entry")
}

fn after<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let at = args.iter().position(|arg| arg == flag)?;
    args.get(at + 1).map(String::as_str)
}

#[test]
fn npm_entries_install_the_locked_version_into_the_app_prefix() {
    let fx = Fixture::new();
    let lark = entry("lark-cli");
    let planned = plan(lark, &fx.env()).expect("plan");
    let args = &planned.pending.args;
    assert!(
        args.iter().any(|arg| arg == "@larksuite/cli@1.0.100"),
        "{args:?}"
    );
    let prefix = crate::runtime_bin::npm_global_dir(fx.root.path());
    assert_eq!(
        after(args, NPM_PREFIX_FLAG).map(PathBuf::from),
        Some(prefix)
    );
    assert!(Path::new(&planned.pending.program).is_absolute());
    assert_eq!(planned.pending.name, "lark-cli");
    assert_eq!(planned.catalog_id, "lark-cli");
    assert!(planned.install_env.is_empty());
}

#[test]
fn winget_entries_append_the_locked_version() {
    let fx = Fixture::new();
    let glab = entry("glab");
    let planned = plan(glab, &fx.env()).expect("plan");
    let args = &planned.pending.args;
    assert!(args.iter().any(|arg| arg == "GLab.GLab"), "{args:?}");
    assert_eq!(
        &args[args.len() - 2..],
        [WINGET_VERSION_FLAG, glab.version.as_str()]
    );
    assert_eq!(
        after(args, WINGET_VERSION_FLAG),
        Some(glab.version.as_str())
    );
}

#[test]
fn install_env_is_carried_and_only_names_reach_the_view() {
    let fx = Fixture::new();
    let dws = entry("dws");
    let planned = plan(dws, &fx.env()).expect("plan");
    assert_eq!(
        planned.install_env,
        [("DWS_NO_SKILLS".to_owned(), "1".to_owned())]
    );
    let shown = view(dws, &planned);
    assert_eq!(shown.install_env_names, ["DWS_NO_SKILLS"]);
    assert_eq!(shown.version, dws.version);
    assert_eq!(shown.command, planned.pending.program);
    assert_eq!(shown.args, planned.pending.args);
}

#[test]
fn non_windows_and_unlockable_sources_are_rejected() {
    let fx = Fixture::new();
    let mut env = fx.env();
    // 这台机器上没有可用的来源（原来的「非 Windows」）。
    env.sources = &[];
    let error = plan(entry("lark-cli"), &env).expect_err("no available source");
    assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));

    let mut pip = entry("lark-cli").clone();
    pip.source = InstallSource::Pip;
    let error = plan(&pip, &fx.env()).expect_err("pip cannot lock a version");
    assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));

    let mut floating = entry("lark-cli").clone();
    floating.version = "latest".to_owned();
    let error = plan(&floating, &fx.env()).expect_err("latest");
    assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));
}
