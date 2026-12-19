//! `app_info` 域：应用版本信息（设置→关于页消费）。
//!
//! 只读、无副作用、不依赖 `AppState`：版本号取自 Tauri 运行时 package info，
//! 让 dev `--config` 版本覆盖与 updater 当前版本保持一致；
//! 构建时间由 `build.rs` 编译期注入（`STABLEDGE_BUILD_UNIX`），平台由
//! `std::env::consts` 拼接。

use serde::Serialize;
use specta::Type;

use crate::commands::error::CommandResult;
use crate::sidecar::bin_names::display_product_name;

#[derive(Debug, Clone, Serialize, Type)]
pub struct AppVersionInfo {
    /// 当前应用版本（语义化版本号，来自 Tauri package info）。
    pub version: String,
    /// 构建时间（Unix 秒）；`build.rs` 未注入时为 0，前端按"未知"展示。
    pub build_unix: i64,
    /// 运行平台标识，形如 `windows-x86_64`。
    pub platform: String,
    /// 产品名（区分正式版 / 内部版等 flavor，来自 Tauri package info）。
    pub product_name: String,
    /// 构建渠道（`STABLEDGE_BUILD_CHANNEL`）；dev 构建未注入时为 `null`。
    pub channel: Option<String>,
    /// 操作系统名称，如 `Windows 11` / `macOS`。
    pub os_name: String,
    /// 操作系统版本号；Windows 含 build 与修订号，如 `10.0.22631.4317`。
    pub os_version: String,
    /// CPU 架构，如 `x86_64` / `aarch64`。
    pub arch: String,
    /// 安装包类型（打包时由 Tauri 写进程序：`deb` / `rpm` / `appimage` / `nsis` / `msi` / `app`）；
    /// dev 构建和取不到时为 `null`。Me 的静态更新清单按它区分 Linux 的 deb 和 rpm。
    pub bundle_type: Option<String>,
}

/// 返回应用版本与运行环境信息。供设置→关于页展示当前版本 / 版本时间 / 平台，
/// 错误报告附带渠道 / 系统版本 / 架构。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn app_version_info(app: tauri::AppHandle) -> CommandResult<AppVersionInfo> {
    let os = crate::diag::env::os_info();
    Ok(AppVersionInfo {
        version: app.package_info().version.to_string(),
        build_unix: crate::diag::env::build_unix(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
        product_name: display_product_name(&app.package_info().name).to_owned(),
        channel: crate::diag::env::build_channel(),
        os_name: os.name,
        os_version: os.version,
        arch: crate::diag::env::arch(),
        bundle_type: tauri::utils::platform::bundle_type().map(|kind| kind.to_string()),
    })
}

/// Dev-only frontend log bridge. The frontend only calls this for `[api:dev]`
/// request diagnostics, so no token/body payload should ever cross this command.
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn app_dev_log(message: String) -> CommandResult<()> {
    let mut msg = message;
    // 按字符边界回退截断：消息可能含中文等多字节字符，裸 `truncate` 会 panic。
    crate::security::exec::truncate_at_char_boundary(&mut msg, 2_000, "...");
    tracing::info!(target: "frontend_dev", "{msg}");
    Ok(())
}

/// 前端 `logger.warn` / `logger.error` 落盘：批量写进 host.log（target `frontend`，
/// 行首 `[frontend]`）。宿主侧再脱敏、截断并限制批大小，见 `observability::frontend_log`。
/// 始终返回 `Ok`：日志通道不向前端回报写入失败，避免前端因此再记一条错误而形成循环。
///
/// 用 async：同步命令跑在主线程，前端告警密集时不该抢窗口消息循环。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn app_frontend_log(
    entries: Vec<crate::observability::frontend_log::FrontendLogEntry>,
) -> CommandResult<()> {
    crate::observability::frontend_log::write_batch(&entries);
    Ok(())
}

/// 读取 OS 当前显示语言（BCP-47 标签，如 `zh-CN` / `en-US`）。
///
/// **为什么不用 `navigator.language`**：WebView 的 `navigator.language` 反映
/// 的是 WebView 运行时的语言协商结果，可能与系统"语言和区域"面板设置脱节
/// （尤其是 WebView2 在某些机器上固定回落到安装语言）。本命令直接向 OS 要
/// 系统区域设置，"跟随系统"语言选项据此才是真实的系统查询而非伪装态。
///
/// 取不到（非 Windows 平台缺失对应环境变量等）时返回空串；前端据此回落
/// `navigator.language` 映射（见 `src/i18n/detectLocale.ts::detectLocale`）。
#[cfg_attr(feature = "gui", tauri::command)]
#[cfg_attr(feature = "gui", specta::specta)]
pub fn app_get_system_locale() -> CommandResult<String> {
    Ok(system_locale::detect())
}

#[cfg(target_os = "windows")]
mod system_locale {
    use windows::Win32::Globalization::GetUserDefaultLocaleName;

    /// `LOCALE_NAME_MAX_LENGTH`（Win32 定义），足够容纳任意 BCP-47 区域标签。
    const LOCALE_NAME_MAX_LENGTH: usize = 85;

    pub fn detect() -> String {
        let mut buf = [0u16; LOCALE_NAME_MAX_LENGTH];
        // SAFETY: `buf` 长度与 API 期望的 `LOCALE_NAME_MAX_LENGTH` 一致，
        // 是该 Win32 API 标准调用形态；返回值为写入的 `u16` 个数（含结尾 0）。
        let len = unsafe { GetUserDefaultLocaleName(&mut buf) };
        if len <= 1 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..(len as usize - 1)])
    }
}

#[cfg(not(target_os = "windows"))]
mod system_locale {
    /// macOS / Linux：从 `LC_ALL` / `LANG` 环境变量取区域设置，
    /// 形如 `zh_CN.UTF-8` → `zh-CN`。都取不到或是 POSIX 默认值时返回空串。
    pub fn detect() -> String {
        for key in ["LC_ALL", "LANG"] {
            if let Ok(raw) = std::env::var(key) {
                let tag = raw.split('.').next().unwrap_or("").replace('_', "-");
                if !tag.is_empty() && tag != "C" && tag != "POSIX" {
                    return tag;
                }
            }
        }
        String::new()
    }
}
