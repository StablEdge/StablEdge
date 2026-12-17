//! 沙箱的 AppArmor 配置不放行时给用户执行的修复命令（对齐稿 v2 9.2 第 4 条：这一版在客户端抄一份）。
//!
//! 抄自图形版 `src/features/settings/tabs/agent/sandboxStatusConstants.ts`（`APPARMOR_FIXES`）；
//! 三个路径和宿主 `src-tauri/src/security/sandbox/linux_apparmor_check.rs`、安装后脚本
//! `src-tauri/sandbox-launcher/apparmor/deb-postinst.sh` 是同一组。**改一处要四处一起改**。
//! 宿主只给建议的种类（`AppArmorProfileAdvice`，snake_case），命令和文案在客户端这一侧。

const PROFILE_PATH: &str = "/etc/apparmor.d/stabledge-sandbox";
const DISABLE_LINK_PATH: &str = "/etc/apparmor.d/disable/stabledge-sandbox";
const PACKAGED_PROFILE_PATH: &str = "/usr/share/stabledge/apparmor/stabledge-sandbox";

/// 修复办法：说明的语言键和要按顺序执行的命令（空表示不给命令）。
#[derive(Debug, PartialEq, Eq)]
pub struct AppArmorFix {
    pub text_key: &'static str,
    pub commands: Vec<String>,
}

/// 加载已经放到位的那份配置（安装后脚本用的也是这一条）。
fn reload_profile() -> String {
    format!("sudo apparmor_parser -r {PROFILE_PATH}")
}

/// 改用包里那份：先加载、加载成了才放到位，连成一条，前一半失败后一半不执行
/// （顺序不能反，原因见图形版同名常量 `USE_PACKAGED_PROFILE` 的注释）。
fn use_packaged_profile() -> String {
    format!(
        "sudo apparmor_parser -r {PACKAGED_PROFILE_PATH} && sudo install -m 644 {PACKAGED_PROFILE_PATH} {PROFILE_PATH}"
    )
}

const COMMANDS_KEY: &str = "tui:sandbox.apparmor.commands";
const REINSTALL_KEY: &str = "tui:sandbox.apparmor.reinstall";

/// 这种建议怎么修；宿主以后新增、这里还不认识的种类返回 `None`（只显示原因码）。
pub fn apparmor_fix(advice: &str) -> Option<AppArmorFix> {
    let (text_key, commands) = match advice {
        "install" | "restore_packaged" => (COMMANDS_KEY, vec![use_packaged_profile()]),
        "reinstall_package" => (REINSTALL_KEY, Vec::new()),
        "enable" => (
            COMMANDS_KEY,
            vec![format!("sudo rm {DISABLE_LINK_PATH}"), reload_profile()],
        ),
        "reload" => (COMMANDS_KEY, vec![reload_profile()]),
        _ => return None,
    };
    Some(AppArmorFix { text_key, commands })
}
