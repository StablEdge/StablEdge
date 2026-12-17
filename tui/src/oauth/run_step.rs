//! CLI 终端类登录、初始化在终端前台跑（支6b C10、K-CLIINIT）：浮层这一步的状态、按键，
//! 和按宿主给的 `exec` 搭好的子进程命令。真跑由 `app/oauth_run.rs` 经 `term::suspend` 做。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crossterm::event::{KeyCode, KeyEvent};

use super::PanelAction;
use crate::protocol::oauth_login::Exec;

/// 最近一次在这里跑的结果（显示在命令下面）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RunNote {
    /// 还没跑过。
    Ready,
    /// 跑完了，复查还没登录上：可以再跑一次。
    NotYet,
    /// 起不来（文件不存在、Windows 上 `.cmd` 参数不安全被 std 拒了）：只能让用户自己跑。
    Failed(String),
}

pub struct RunStep {
    /// 整行命令：显示用，起不来时让用户复制去别的终端跑。
    pub command_line: String,
    /// 能在这里跑时才有（宿主给了、列了能力、program 是存在的绝对路径，见 [`runnable`]）。
    pub exec: Option<Exec>,
    /// 这是初始化步骤：跑完（或用户自己跑完按 Enter）接着登录。
    pub setup: bool,
    pub note: RunNote,
}

impl RunStep {
    pub fn new(command_line: String, exec: Option<Exec>, setup: bool) -> Self {
        Self {
            command_line,
            exec,
            setup,
            note: RunNote::Ready,
        }
    }

    /// Enter 会在这里跑命令（起不来过一次就不再试，免得反复退出全屏）。
    pub fn can_run(&self) -> bool {
        self.exec.is_some() && !matches!(self.note, RunNote::Failed(_))
    }

    pub fn key(&self, key: &KeyEvent) -> PanelAction {
        match key.code {
            KeyCode::Esc => PanelAction::Close,
            KeyCode::Enter if self.can_run() => PanelAction::RunHere,
            KeyCode::Enter if self.setup => PanelAction::ContinueLogin,
            KeyCode::Enter => PanelAction::Close,
            _ => PanelAction::Stay,
        }
    }
}

/// 宿主给的 `exec` 能不能在这里跑：宿主列了 `cli.login.run_here`，program 是存在的绝对路径。
/// `exists` 单测打桩。
pub fn runnable(
    exec: Option<Exec>,
    host_can: bool,
    exists: impl Fn(&Path) -> bool,
) -> Option<Exec> {
    exec.filter(|e| {
        let program = Path::new(&e.program);
        host_can && program.is_absolute() && exists(program)
    })
}

/// 按 `exec` 搭子进程：先去掉 `env_remove`，只设 PATH，cwd 没给就用系统临时目录，标准输入输出都继承
/// （同宿主 `cli/catalog/exec.rs::apply_env(.., with_run_env=false)`）。
pub fn command(exec: &Exec) -> Command {
    let mut cmd = Command::new(&exec.program);
    cmd.args(&exec.args);
    for name in &exec.env_remove {
        cmd.env_remove(name);
    }
    for (name, value) in &exec.env {
        cmd.env(name, value);
    }
    let cwd = if exec.cwd.is_empty() {
        std::env::temp_dir()
    } else {
        PathBuf::from(&exec.cwd)
    };
    cmd.current_dir(cwd)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    cmd
}

#[cfg(test)]
#[path = "run_step_tests.rs"]
mod tests;
