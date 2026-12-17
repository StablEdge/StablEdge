//! 「选择其他应用…」的 macOS 实现（仅 macOS 编译）。
//!
//! - 枚举：`NSWorkspace URLsForApplicationsToOpenURL:`（macOS 12+；更早的系统只返回默认
//!   程序 `URLForApplicationToOpenURL:`），经 `osascript -l JavaScript` 的 ObjC 桥调用，
//!   不引入新的原生依赖。用临时目录里的同扩展名空文件做探针，只按类型枚举。
//! - 标识：bundle id（没有时用 .app 路径）；打开时重新枚举核对后 `open -a <.app> <文件>`。
//! - 兜底：AppleScript `choose application`（系统的应用选择框，只能选已注册的 .app），
//!   选完 `open -a` 打开，不改系统关联。
//! - 图标：暂不提取（与 `system_app` 在 macOS 上的行为一致），前端用通用图标。

use super::open_handlers::{select_by_token, HandlerCandidate};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::Command;

const OSASCRIPT: &str = "/usr/bin/osascript";
const OPEN_BIN: &str = "/usr/bin/open";
const PROBE_DIR: &str = "stabledge-open-probe";
const PROBE_STEM: &str = "probe";
const APP_SUFFIX: &str = ".app";
/// AppleScript 用户取消的错误号。
const USER_CANCELED: &str = "-128";

const LIST_SCRIPT: &str = r#"
function run(argv) {
  ObjC.import('AppKit');
  var ws = $.NSWorkspace.sharedWorkspace;
  var fm = $.NSFileManager.defaultManager;
  var url = $.NSURL.fileURLWithPath(argv[0]);
  var preferred = ws.URLForApplicationToOpenURL(url);
  var preferredPath = preferred.isNil() ? '' : ObjC.unwrap(preferred.path);
  var urls = ws.respondsToSelector('URLsForApplicationsToOpenURL:')
    ? ws.URLsForApplicationsToOpenURL(url)
    : (preferred.isNil() ? $.NSArray.array : $.NSArray.arrayWithObject(preferred));
  var out = [];
  for (var i = 0; i < urls.count; i++) {
    var app = urls.objectAtIndex(i);
    var path = ObjC.unwrap(app.path);
    var bundle = $.NSBundle.bundleWithURL(app);
    var id = bundle.isNil() ? '' : (ObjC.unwrap(bundle.bundleIdentifier) || '');
    var name = ObjC.unwrap(fm.displayNameAtPath(path)) || path;
    out.push({ id: id, path: path, name: name, isDefault: path === preferredPath });
  }
  return JSON.stringify(out);
}
"#;

const CHOOSE_SCRIPT: &str = "POSIX path of (choose application as alias)";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MacApp {
    id: String,
    path: String,
    name: String,
    is_default: bool,
}

fn probe_file(ext: &str) -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(PROBE_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("probe dir: {e}"))?;
    let file = dir.join(format!("{PROBE_STEM}.{ext}"));
    if !file.exists() {
        std::fs::write(&file, b"").map_err(|e| format!("probe file: {e}"))?;
    }
    Ok(file)
}

fn display_name(name: &str) -> String {
    name.strip_suffix(APP_SUFFIX).unwrap_or(name).to_string()
}

fn enumerate(ext: &str) -> Result<Vec<(PathBuf, HandlerCandidate)>, String> {
    let probe = probe_file(ext)?;
    let output = crate::process::no_window::std_command(OSASCRIPT)
        .args(["-l", "JavaScript", "-e", LIST_SCRIPT])
        .arg(&probe)
        .output()
        .map_err(|e| format!("osascript: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let apps: Vec<MacApp> = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("parse application list: {e}"))?;
    Ok(apps
        .into_iter()
        .filter(|app| app.path.ends_with(APP_SUFFIX))
        .map(|app| {
            let identity = if app.id.is_empty() {
                app.path.clone()
            } else {
                app.id
            };
            let candidate = HandlerCandidate {
                identity,
                name: display_name(&app.name),
                icon: None,
                is_default: app.is_default,
            };
            (PathBuf::from(app.path), candidate)
        })
        .collect())
}

pub(super) fn list(ext: &str) -> Result<Vec<HandlerCandidate>, String> {
    Ok(enumerate(ext)?.into_iter().map(|(_, c)| c).collect())
}

fn open_with_app(app: &Path, path: &Path) -> Result<(), String> {
    let status = Command::new(OPEN_BIN)
        .arg("-a")
        .arg(app)
        .arg(path)
        .status()
        .map_err(|e| format!("open -a: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open -a exited with {status}"))
    }
}

pub(super) fn open(path: &Path, ext: &str, token: &str) -> Result<bool, String> {
    let (apps, candidates): (Vec<_>, Vec<_>) = enumerate(ext)?.into_iter().unzip();
    let Some(index) = select_by_token(&candidates, token) else {
        return Ok(false);
    };
    open_with_app(&apps[index], path)?;
    Ok(true)
}

pub(super) fn dialog(path: &Path) -> Result<bool, String> {
    let output = Command::new(OSASCRIPT)
        .args(["-e", CHOOSE_SCRIPT])
        .output()
        .map_err(|e| format!("osascript: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains(USER_CANCELED) {
            return Ok(false);
        }
        return Err(stderr.trim().to_string());
    }
    let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let app = PathBuf::from(chosen.trim_end_matches('/'));
    let is_bundle = app.is_dir() && app.to_string_lossy().ends_with(APP_SUFFIX);
    if !is_bundle {
        return Err(format!("not an application bundle: {}", app.display()));
    }
    open_with_app(&app, path)?;
    Ok(true)
}
