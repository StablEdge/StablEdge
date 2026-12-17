//! 命令模板：安装方式 + 包名 + 安装脚本开关 + npm 全局 prefix → 参数与风险码（纯函数，不碰磁盘）。
//! npm 全局安装固定带 `--prefix <runtime/npm-global>`：不这样指定时，内置 npm 的默认全局目录就是安装目录
//! 里的 `node/`，应用升级或重装时装在里面的 CLI 会丢。
//!
//! 是否加 `--ignore-scripts` / `--only-binary=:all:`、是否带 `runs_install_scripts` 只由
//! [`RunScripts`]（默认 [`super::constants::CLI_INSTALL_RUN_SCRIPTS_DEFAULT`]）推导。npx 固定不跑安装脚本。

use super::super::constants::{NPX_IGNORE_SCRIPTS_FLAG, NPX_YES_FLAG};
use super::constants::{
    RunScripts, NPM_GLOBAL_ARGS, NPM_GLOBAL_ARGS_TAIL, NPM_IGNORE_SCRIPTS_FLAG, NPM_PREFIX_FLAG,
    PIP_ARGS, PIP_ONLY_BINARY_FLAG, RISK_RUNS_INSTALL_SCRIPTS, WINGET_ARGS_HEAD, WINGET_ARGS_TAIL,
};
use super::package::InstallMode;
use std::path::Path;

fn owned(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

/// 安装器参数（不含程序本身）。`npm_prefix` 只对 npm 全局安装有意义。
pub fn args(
    mode: InstallMode,
    package: &str,
    run_scripts: RunScripts,
    npm_prefix: &Path,
) -> Vec<String> {
    let mut args = Vec::new();
    match mode {
        InstallMode::Winget => {
            args.extend(owned(WINGET_ARGS_HEAD));
            args.push(package.to_owned());
            args.extend(owned(WINGET_ARGS_TAIL));
        }
        InstallMode::NpmGlobal => {
            args.extend(owned(NPM_GLOBAL_ARGS));
            args.push(NPM_PREFIX_FLAG.to_owned());
            args.push(npm_prefix.display().to_string());
            args.extend(owned(NPM_GLOBAL_ARGS_TAIL));
            if !run_scripts.npm_global {
                args.push(NPM_IGNORE_SCRIPTS_FLAG.to_owned());
            }
            args.push(package.to_owned());
        }
        InstallMode::Npx => {
            args.extend(owned(&[NPX_YES_FLAG, NPX_IGNORE_SCRIPTS_FLAG]));
            args.push(package.to_owned());
        }
        InstallMode::Pip => {
            args.extend(owned(PIP_ARGS));
            if !run_scripts.pip {
                args.push(PIP_ONLY_BINARY_FLAG.to_owned());
            }
            args.push(package.to_owned());
        }
    }
    args
}

/// 安装方式本身带来的风险码（同名提示由 preview 另加）。
pub fn risk(mode: InstallMode, run_scripts: RunScripts) -> Vec<&'static str> {
    let runs = match mode {
        InstallMode::NpmGlobal => run_scripts.npm_global,
        InstallMode::Pip => run_scripts.pip,
        InstallMode::Winget | InstallMode::Npx => false,
    };
    if runs {
        vec![RISK_RUNS_INSTALL_SCRIPTS]
    } else {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::super::constants::CLI_INSTALL_RUN_SCRIPTS_DEFAULT;
    use super::*;
    use crate::mcp::constants_launch::{CMD_META_CHARS, CMD_UNSAFE_CHARS};

    const ON: RunScripts = RunScripts {
        npm_global: true,
        pip: true,
    };
    const OFF: RunScripts = RunScripts {
        npm_global: false,
        pip: false,
    };
    /// 不含 cmd 元字符的 prefix：元字符检查只针对模板本身；带空格的真实 prefix 见 resolve_tests。
    const PREFIX: &str = r"C:\data\runtime\npm-global";

    fn args(mode: InstallMode, package: &str, run_scripts: RunScripts) -> Vec<String> {
        super::args(mode, package, run_scripts, Path::new(PREFIX))
    }

    #[test]
    fn default_runs_install_scripts_for_npm_global_and_pip() {
        assert_eq!(CLI_INSTALL_RUN_SCRIPTS_DEFAULT, ON);
    }

    #[test]
    fn templates_match_the_contract() {
        assert_eq!(
            args(InstallMode::Winget, "GitHub.cli", ON),
            owned(&[
                "install",
                "--id",
                "GitHub.cli",
                "--exact",
                "--source",
                "winget",
                "--silent",
                "--accept-source-agreements",
                "--accept-package-agreements",
                "--disable-interactivity",
            ])
        );
        assert_eq!(
            args(InstallMode::NpmGlobal, "typescript", ON),
            owned(&[
                "install",
                "--global",
                "--prefix",
                PREFIX,
                "--no-fund",
                "--no-audit",
                "typescript"
            ])
        );
        assert_eq!(
            args(InstallMode::Npx, "cowsay@1.6.0", ON),
            owned(&["--yes", "--ignore-scripts", "cowsay@1.6.0"])
        );
        assert_eq!(
            args(InstallMode::Pip, "httpie", ON),
            owned(&[
                "-m",
                "pip",
                "install",
                "--user",
                "--no-input",
                "--disable-pip-version-check",
                "httpie",
            ])
        );
    }

    /// 参数注入把开关取反：args 与风险码跟着变；npx 与 winget 不受影响。
    #[test]
    fn run_scripts_switch_drives_args_and_risk() {
        assert_eq!(
            risk(InstallMode::NpmGlobal, ON),
            vec![RISK_RUNS_INSTALL_SCRIPTS]
        );
        assert_eq!(risk(InstallMode::Pip, ON), vec![RISK_RUNS_INSTALL_SCRIPTS]);
        assert!(risk(InstallMode::NpmGlobal, OFF).is_empty());
        assert!(risk(InstallMode::Pip, OFF).is_empty());
        let npm = args(InstallMode::NpmGlobal, "typescript", OFF);
        assert_eq!(npm[npm.len() - 2], NPM_IGNORE_SCRIPTS_FLAG);
        let pip = args(InstallMode::Pip, "httpie", OFF);
        assert_eq!(pip[pip.len() - 2], PIP_ONLY_BINARY_FLAG);
        assert!(!args(InstallMode::NpmGlobal, "x", ON).contains(&NPM_IGNORE_SCRIPTS_FLAG.into()));
        assert!(!args(InstallMode::Pip, "x", ON).contains(&PIP_ONLY_BINARY_FLAG.into()));
        for run_scripts in [ON, OFF] {
            assert!(risk(InstallMode::Winget, run_scripts).is_empty());
            assert!(risk(InstallMode::Npx, run_scripts).is_empty());
            assert_eq!(
                args(InstallMode::Npx, "cowsay@1.6.0", run_scripts),
                args(InstallMode::Npx, "cowsay@1.6.0", ON)
            );
        }
    }

    /// prefix 只给 npm 全局安装；其他来源的参数与 prefix 无关。
    #[test]
    fn only_npm_global_carries_the_prefix() {
        let other = Path::new(r"D:\other");
        for mode in [InstallMode::Winget, InstallMode::Npx, InstallMode::Pip] {
            assert_eq!(super::args(mode, "x", ON, other), args(mode, "x", ON));
        }
        let npm = super::args(InstallMode::NpmGlobal, "x", ON, other);
        let at = npm
            .iter()
            .position(|arg| arg == NPM_PREFIX_FLAG)
            .expect("flag");
        assert_eq!(npm[at + 1], other.display().to_string());
    }

    /// npm / npx 在 Windows 上是 `.cmd`：参数经标准库的批处理转义，不能带 cmd 不安全字符或元字符。
    #[test]
    fn batch_installer_args_have_no_cmd_special_chars() {
        for run_scripts in [ON, OFF] {
            for (mode, package) in [
                (InstallMode::NpmGlobal, "@scope/tool@1.0.0"),
                (InstallMode::Npx, "@scope/tool@1.0.0"),
            ] {
                for arg in args(mode, package, run_scripts) {
                    assert!(
                        !arg.contains(CMD_UNSAFE_CHARS) && !arg.contains(CMD_META_CHARS),
                        "{arg:?}"
                    );
                }
            }
        }
    }
}
