//! 可选授权：让 Agent 操作系统自带 App（照片 / 日历 / 提醒事项 / 通讯录 / 备忘录 / 邮件 / 访达）。
//!
//! Agent 经终端 `osascript` 用 AppleScript 操作这些 App；子进程的 TCC 负责进程是 StablEdge，
//! 所以提前给 StablEdge 申请「自动化 › 控制 X」即可，任务中途不会再弹框。
//!
//! `AEDeterminePermissionToAutomateTarget` 只能对**正在运行**的 App 查询 / 弹框：
//! - 查询：没在运行 → 用记下的上一次结果，没记过才是 `Unknown`（不弹框也拿不到结果）；
//! - 请求：没在运行时先 `open -g -j`（后台、隐藏）启动，等它起来再弹框；授权后用一条 quit
//!   Apple Event 把我们拉起的 App 关掉（没授权时发不了，留着由用户自己关）。
//!
//! 授权后 App 被关掉，再查就又是「没在运行」：「全部申请」后各行闪一下「已授权」又回到「未确认」。
//! 所以把 App 运行时查到的确定结果（已授权 / 已拒绝）记在数据根目录 `app_automation.json`，
//! 没在运行时用它（保护清单 §68）。用户在系统设置里撤销后，要等 App 下次运行时查到才更新。
//!
//! 只在 macOS 编译（mac 分支，保护清单 §36）。

use super::platform::{automation_answer, AutomationAnswer};
use super::{SystemPrivacyKind, SystemPrivacyState};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 等被拉起的 App 能接收 Apple Events 的上限。
const LAUNCH_WAIT: Duration = Duration::from_secs(10);
const LAUNCH_POLL: Duration = Duration::from_millis(250);

fn bundle_id(kind: SystemPrivacyKind) -> Option<&'static str> {
    Some(match kind {
        SystemPrivacyKind::Photos => "com.apple.Photos",
        SystemPrivacyKind::Calendar => "com.apple.iCal",
        SystemPrivacyKind::Reminders => "com.apple.reminders",
        SystemPrivacyKind::Contacts => "com.apple.AddressBook",
        SystemPrivacyKind::Notes => "com.apple.Notes",
        SystemPrivacyKind::Mail => "com.apple.mail",
        SystemPrivacyKind::Finder => "com.apple.finder",
        _ => return None,
    })
}

fn to_state(answer: AutomationAnswer) -> SystemPrivacyState {
    match answer {
        AutomationAnswer::Granted => SystemPrivacyState::Granted,
        AutomationAnswer::Denied | AutomationAnswer::NotDetermined => {
            SystemPrivacyState::NotGranted
        }
        AutomationAnswer::NotRunning => SystemPrivacyState::Unknown,
    }
}

const REMEMBERED_FILE: &str = "app_automation.json";
const GRANTED: &str = "granted";
const DENIED: &str = "denied";

/// 按 bundle id 记下的确定结果；`None` 表示还没从文件读过。
static REMEMBERED: Mutex<Option<BTreeMap<String, String>>> = Mutex::new(None);

fn remembered_path() -> PathBuf {
    crate::storage::data_root::config_dir().join(REMEMBERED_FILE)
}

fn load_remembered() -> BTreeMap<String, String> {
    std::fs::read(remembered_path())
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_remembered(map: &BTreeMap<String, String>) {
    let path = remembered_path();
    let result = (|| -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let staging = path.with_extension("json.tmp");
        std::fs::write(&staging, serde_json::to_vec_pretty(map).unwrap_or_default())?;
        std::fs::rename(&staging, &path)
    })();
    if let Err(error) = result {
        tracing::warn!(%error, "save app automation answers failed");
    }
}

/// 记下记忆里的值；`AutomationAnswer::NotRunning` 不动，`NotDetermined` 清掉（可以再申请）。
fn next_remembered(answer: AutomationAnswer) -> Option<Option<&'static str>> {
    match answer {
        AutomationAnswer::Granted => Some(Some(GRANTED)),
        AutomationAnswer::Denied => Some(Some(DENIED)),
        AutomationAnswer::NotDetermined => Some(None),
        AutomationAnswer::NotRunning => None,
    }
}

fn remembered_state(value: Option<&str>) -> SystemPrivacyState {
    match value {
        Some(GRANTED) => SystemPrivacyState::Granted,
        Some(DENIED) => SystemPrivacyState::NotGranted,
        _ => SystemPrivacyState::Unknown,
    }
}

/// App 运行时查到的结果写进记忆；没在运行时返回记下的结果。
fn resolve(id: &str, answer: AutomationAnswer) -> SystemPrivacyState {
    let Ok(mut guard) = REMEMBERED.lock() else {
        return to_state(answer);
    };
    let map = guard.get_or_insert_with(load_remembered);
    match next_remembered(answer) {
        None => remembered_state(map.get(id).map(String::as_str)),
        Some(next) => {
            if map.get(id).map(String::as_str) != next {
                match next {
                    Some(value) => map.insert(id.to_owned(), value.to_owned()),
                    None => map.remove(id),
                };
                save_remembered(map);
            }
            to_state(answer)
        }
    }
}

/// 不弹框查询；App 没在运行时用记下的结果，没记过是 `Unknown`。
pub(super) fn state(kind: SystemPrivacyKind) -> SystemPrivacyState {
    bundle_id(kind).map_or(SystemPrivacyState::Unsupported, |id| {
        resolve(id, automation_answer(id, false))
    })
}

/// 后台隐藏启动，等到能查询（不再是 NotRunning）为止；超时返回 false。
fn launch_hidden(id: &str) -> bool {
    let launched = Command::new("/usr/bin/open")
        .args(["-g", "-j", "-b", id])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !launched {
        tracing::debug!(bundle_id = id, "open -g -j failed");
        return false;
    }
    let deadline = Instant::now() + LAUNCH_WAIT;
    while Instant::now() < deadline {
        if automation_answer(id, false) != AutomationAnswer::NotRunning {
            return true;
        }
        std::thread::sleep(LAUNCH_POLL);
    }
    false
}

fn quit(id: &str) {
    let script = format!("tell application id \"{id}\" to quit");
    let _ = Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// 申请自动化授权（阻塞到用户作答，不能在主线程调用）。
pub(super) fn request(kind: SystemPrivacyKind) {
    let Some(id) = bundle_id(kind) else {
        return;
    };
    let launched =
        automation_answer(id, false) == AutomationAnswer::NotRunning && launch_hidden(id);
    let answer = automation_answer(id, true);
    // 下面可能把 App 关掉，先把结果记下来（§68）。
    let _ = resolve(id, answer);
    if launched && answer == AutomationAnswer::Granted {
        quit(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_app_kind_has_a_bundle_id_and_others_do_not() {
        for kind in [
            SystemPrivacyKind::Photos,
            SystemPrivacyKind::Calendar,
            SystemPrivacyKind::Reminders,
            SystemPrivacyKind::Contacts,
            SystemPrivacyKind::Notes,
            SystemPrivacyKind::Mail,
            SystemPrivacyKind::Finder,
        ] {
            assert!(
                bundle_id(kind).is_some_and(|id| id.starts_with("com.apple.")),
                "{kind:?}"
            );
        }
        for kind in [
            SystemPrivacyKind::Files,
            SystemPrivacyKind::ICloudDrive,
            SystemPrivacyKind::Automation,
        ] {
            assert_eq!(bundle_id(kind), None);
        }
    }

    #[test]
    fn only_definite_answers_are_remembered() {
        assert_eq!(
            next_remembered(AutomationAnswer::Granted),
            Some(Some(GRANTED))
        );
        assert_eq!(
            next_remembered(AutomationAnswer::Denied),
            Some(Some(DENIED))
        );
        assert_eq!(next_remembered(AutomationAnswer::NotDetermined), Some(None));
        assert_eq!(next_remembered(AutomationAnswer::NotRunning), None);
        assert_eq!(remembered_state(Some(GRANTED)), SystemPrivacyState::Granted);
        assert_eq!(
            remembered_state(Some(DENIED)),
            SystemPrivacyState::NotGranted
        );
        assert_eq!(remembered_state(Some("bogus")), SystemPrivacyState::Unknown);
        assert_eq!(remembered_state(None), SystemPrivacyState::Unknown);
    }

    #[test]
    fn not_running_maps_to_unknown_not_denied() {
        assert_eq!(
            to_state(AutomationAnswer::NotRunning),
            SystemPrivacyState::Unknown
        );
        assert_eq!(
            to_state(AutomationAnswer::NotDetermined),
            SystemPrivacyState::NotGranted
        );
        assert_eq!(
            to_state(AutomationAnswer::Granted),
            SystemPrivacyState::Granted
        );
    }
}
