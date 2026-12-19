//! macOS：用户级 LaunchAgent（`~/Library/LaunchAgents/<label>.plist`）实现开机启动。
//!
//! 现在只用于开发态裸二进制、macOS 12 等拿不到 `SMAppService` 的情况，以及迁移前读删旧 plist；
//! 安装包里的 .app 改用 [`super::login_item`]（保护清单 §48：旧 plist 在系统设置里显示成开发者名，
//! 和合盖助手那一行分开，用户会认错）。LaunchAgent 能原样带上 `--autostart`，与 Windows `Run`
//! 项的数据 `"<exe>" --autostart` 一致。
//!
//! - 只写文件，不调用 `launchctl`：用户下次登录时 launchd 自动加载
//!   `~/Library/LaunchAgents` 下的 plist。关闭即删除文件。
//! - `label` 取运行中 .app 的 bundle identifier 加后缀，正式版 / 内部版
//!   （`STABLEDGE_APP_IDENTIFIER` 覆盖的 identifier）各写各的，互不覆盖；开发态裸二进制
//!   没有 bundle，用单独的 `.dev` label，不会覆盖已安装正式版写入的项。
//! - 从「下载」里直接运行、被 Gatekeeper 路径随机化（App Translocation）的 .app 拒绝开启：
//!   那个只读的随机路径重启后就不存在了。
//! - 路径漂移（用户把 .app 挪了位置）时与 Windows 一样视为「已开启」，并按调用方
//!   要求改写为当前路径。

use std::io;
use std::path::{Path, PathBuf};

use super::constants::AUTOSTART_ARG;

/// 取不到 bundle identifier（开发态裸二进制）时的兜底：`tauri.conf.json` 的 identifier
/// 加 `.dev`，与正式包的 label 区分开。
const FALLBACK_BUNDLE_ID: &str = "com.agent-desktop.app.dev";
/// Gatekeeper 路径随机化后的挂载点里必有的一段。
const TRANSLOCATION_MARKER: &str = "/AppTranslocation/";
/// LaunchAgent label 后缀：避免与 bundle identifier 本身（LaunchServices 登记）同名。
const LABEL_SUFFIX: &str = ".autostart";
/// 相对用户主目录的 LaunchAgents 目录。
const LAUNCH_AGENTS_DIR: &str = "Library/LaunchAgents";

/// 一个 LaunchAgent 开机启动项：写在 `dir/<label>.plist`，启动 `exe --autostart`。
#[derive(Debug, Clone)]
pub struct LaunchAgent {
    dir: PathBuf,
    label: String,
    exe: PathBuf,
}

impl LaunchAgent {
    pub fn new(dir: PathBuf, label: String, exe: PathBuf) -> Self {
        Self { dir, label, exe }
    }

    /// 当前进程对应的开机启动项：`~/Library/LaunchAgents/<bundle id>.autostart.plist`。
    pub fn for_current_app() -> io::Result<Self> {
        let exe = std::env::current_exe()?;
        if is_translocated(&exe) {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "StablEdge is running from a translocated location; move it to /Applications first",
            ));
        }
        let home = dirs::home_dir()
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "home directory not found"))?;
        let label = agent_label(current_bundle_id().as_deref());
        Ok(Self::new(home.join(LAUNCH_AGENTS_DIR), label, exe))
    }

    pub fn plist_path(&self) -> PathBuf {
        self.dir.join(format!("{}.plist", self.label))
    }

    fn expected(&self) -> String {
        plist_contents(&self.label, &self.exe)
    }

    /// 读取「是否开启」：plist 存在即开启；内容与当前 exe 不一致（.app 被移动）时，
    /// `correct_stale` 为真则尽力改写，改写失败只记日志，不影响返回值。
    pub fn query(&self, correct_stale: bool) -> io::Result<bool> {
        let current = match std::fs::read_to_string(self.plist_path()) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        };
        if correct_stale && current != self.expected() {
            match self.write() {
                Ok(()) => tracing::info!("autostart: corrected LaunchAgent to current executable"),
                Err(error) => {
                    tracing::warn!(%error, "autostart: failed to correct stale LaunchAgent")
                }
            }
        }
        Ok(true)
    }

    /// 开启：写入（覆盖）plist；关闭：删除 plist，不存在视为成功。
    pub fn apply(&self, enabled: bool) -> io::Result<()> {
        if enabled {
            return self.write();
        }
        match std::fs::remove_file(self.plist_path()) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// 先写同目录临时文件再 rename，launchd 不会读到半截内容。
    fn write(&self) -> io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let target = self.plist_path();
        let staging = self.dir.join(format!(".{}.plist.tmp", self.label));
        std::fs::write(&staging, self.expected())?;
        std::fs::rename(&staging, &target).inspect_err(|_| {
            let _ = std::fs::remove_file(&staging);
        })
    }
}

/// 运行中 .app 的 bundle identifier；开发态裸二进制没有 bundle 时为 `None`。
fn current_bundle_id() -> Option<String> {
    objc2_foundation::NSBundle::mainBundle()
        .bundleIdentifier()
        .map(|id| id.to_string())
}

/// 可执行文件是否位于 App Translocation 的随机只读挂载点里。
pub fn is_translocated(exe: &Path) -> bool {
    exe.to_string_lossy().contains(TRANSLOCATION_MARKER)
}

/// LaunchAgent label：`<bundle id>.autostart`；没有 bundle id 时用 `.dev` 兜底。
pub fn agent_label(bundle_id: Option<&str>) -> String {
    let base = bundle_id
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .unwrap_or(FALLBACK_BUNDLE_ID);
    format!("{base}{LABEL_SUFFIX}")
}

/// plist 文本：登录时（`RunAtLoad`）在图形会话（`Aqua`）里执行 `exe --autostart`。
pub fn plist_contents(label: &str, exe: &Path) -> String {
    let label = xml_escape(label);
    let exe = xml_escape(&exe.to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{label}</string>
	<key>ProgramArguments</key>
	<array>
		<string>{exe}</string>
		<string>{AUTOSTART_ARG}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
	<key>ProcessType</key>
	<string>Interactive</string>
</dict>
</plist>
"#
    )
}

/// plist `<string>` 内容转义（路径里可能有 `&`）。
pub fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = "/Applications/StablEdge.app/Contents/MacOS/StablEdge";
    const OLD_EXE: &str = "/Users/me/Downloads/StablEdge.app/Contents/MacOS/StablEdge";

    fn agent(dir: &Path, exe: &str) -> LaunchAgent {
        LaunchAgent::new(
            dir.to_path_buf(),
            agent_label(Some("com.agent-desktop.app")),
            PathBuf::from(exe),
        )
    }

    #[test]
    fn label_uses_bundle_id_or_fallback() {
        assert_eq!(
            agent_label(Some("com.stabledge.internal")),
            "com.stabledge.internal.autostart"
        );
        assert_eq!(
            agent_label(Some("com.agent-desktop.app")),
            "com.agent-desktop.app.autostart"
        );
        assert_eq!(agent_label(None), "com.agent-desktop.app.dev.autostart");
        assert_eq!(
            agent_label(Some("  ")),
            "com.agent-desktop.app.dev.autostart"
        );
    }

    #[test]
    fn detects_translocated_executable() {
        assert!(is_translocated(Path::new(
            "/private/var/folders/xy/T/AppTranslocation/1A2B/d/StablEdge.app/Contents/MacOS/StablEdge"
        )));
        assert!(!is_translocated(Path::new(EXE)));
        assert!(!is_translocated(Path::new(OLD_EXE)));
    }

    #[test]
    fn plist_runs_exe_with_autostart_flag_at_login() {
        let text = plist_contents("com.agent-desktop.app.autostart", Path::new(EXE));
        assert!(text.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"));
        assert!(
            text.contains("<key>Label</key>\n\t<string>com.agent-desktop.app.autostart</string>")
        );
        assert!(text.contains(&format!(
            "<array>\n\t\t<string>{EXE}</string>\n\t\t<string>--autostart</string>\n\t</array>"
        )));
        assert!(text.contains("<key>RunAtLoad</key>\n\t<true/>"));
        assert!(text.contains("<string>Aqua</string>"));
        assert!(text.trim_end().ends_with("</plist>"));
    }

    #[test]
    fn plist_escapes_xml_special_characters() {
        let text = plist_contents("a.autostart", Path::new("/Apps/R&D <x>/A'\"pp"));
        assert!(text.contains("<string>/Apps/R&amp;D &lt;x&gt;/A&apos;&quot;pp</string>"));
        assert_eq!(xml_escape("plain/path"), "plain/path");
    }

    #[test]
    fn query_off_when_plist_missing() {
        let dir = tempfile::tempdir().unwrap();
        let item = agent(&dir.path().join("LaunchAgents"), EXE);
        assert!(!item.query(true).unwrap());
        assert!(!item.plist_path().exists());
    }

    #[test]
    fn enable_writes_plist_creating_dir_then_disable_removes() {
        let dir = tempfile::tempdir().unwrap();
        let item = agent(&dir.path().join("LaunchAgents"), EXE);
        item.apply(true).unwrap();
        assert_eq!(
            item.plist_path().file_name().unwrap(),
            "com.agent-desktop.app.autostart.plist"
        );
        assert_eq!(
            std::fs::read_to_string(item.plist_path()).unwrap(),
            item.expected()
        );
        assert!(item.query(true).unwrap());
        item.apply(false).unwrap();
        assert!(!item.plist_path().exists());
        assert!(!item.query(true).unwrap());
        // 再关一次也成功（幂等）。
        item.apply(false).unwrap();
    }

    #[test]
    fn query_corrects_stale_path_and_reports_on() {
        let dir = tempfile::tempdir().unwrap();
        agent(dir.path(), OLD_EXE).apply(true).unwrap();
        let item = agent(dir.path(), EXE);
        assert!(item.query(true).unwrap());
        assert_eq!(
            std::fs::read_to_string(item.plist_path()).unwrap(),
            item.expected()
        );
    }

    #[test]
    fn query_keeps_stale_path_when_correction_disabled() {
        let dir = tempfile::tempdir().unwrap();
        let old = agent(dir.path(), OLD_EXE);
        old.apply(true).unwrap();
        let item = agent(dir.path(), EXE);
        assert!(item.query(false).unwrap());
        assert_eq!(
            std::fs::read_to_string(item.plist_path()).unwrap(),
            old.expected()
        );
    }
}
