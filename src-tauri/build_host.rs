//! 关掉 `gui` feature 时（纯终端宿主 `stabledge-host`）的构建步骤：不跑 tauri-build，
//! Windows 上自己给 exe 嵌 manifest、版本信息与图标。
//!
//! - manifest（`windows-host-manifest.xml`）：`asInvoker`、DPI 感知；和图形版一样由链接器
//!   `/MANIFEST:EMBED` 嵌入，不走资源文件，单测二进制也带同一份。manifest 自带 trustInfo，
//!   所以 `/MANIFESTUAC:NO`，不让链接器再生成一份 UAC 段。
//! - 版本信息：唯一来源是 `CARGO_PKG_VERSION`（`src-tauri/Cargo.toml`，`npm run check:version`
//!   核对它与 package.json / tauri.conf.json 一致），这里不写死版本号。
//! - 关掉 gui 时包里只有 `stabledge-host` 这一个 bin（另两个 `required-features = ["gui"]`），
//!   资源用 `compile()` 编给全部目标即可（tauri-winres 0.3.5 的 `compile_for` 找不到自己写的
//!   `.rc`，不能用）。
//! - 延迟加载：`stabledge-host` 把 user32 / gdi32 / shcore 改成 `/DELAYLOAD`（链 `delayimp.lib`）。这三个
//!   DLL 只在截屏等图形调用第一次发生时才载入；没有交互桌面的机器上宿主先看
//!   `host::capabilities`，根本不调它们。只给这个 bin 加（`rustc-link-arg-bin`），图形版不动；导入表由
//!   `npm run check:host-imports` 核对（常规导入里不许有 user32 / gdi32）。

/// 宿主 manifest，相对 `CARGO_MANIFEST_DIR`。
#[cfg(all(windows, target_env = "msvc"))]
const HOST_MANIFEST: &str = "windows-host-manifest.xml";
/// exe 图标，与图形版同一个。
#[cfg(all(windows, target_env = "msvc"))]
const HOST_ICON: &str = "icons/icon.ico";
/// 图标资源 id：同 tauri-build（`IDI_APPLICATION`），资源管理器按它取 exe 图标。
#[cfg(all(windows, target_env = "msvc"))]
const ICON_RESOURCE_ID: &str = "32512";
#[cfg(all(windows, target_env = "msvc"))]
const PRODUCT_NAME: &str = "StablEdge";
#[cfg(all(windows, target_env = "msvc"))]
const FILE_DESCRIPTION: &str = "StablEdge terminal host";
#[cfg(all(windows, target_env = "msvc"))]
const ORIGINAL_FILENAME: &str = "stabledge-host.exe";
/// Win32 版本号四段各占 16 位：major.minor.patch.0。
#[cfg(all(windows, target_env = "msvc"))]
const VERSION_FIELD_BITS: u32 = 16;
#[cfg(all(windows, target_env = "msvc"))]
const VERSION_FIELDS: usize = 3;
/// 延迟加载的图形子系统 DLL（显示器枚举、屏幕 DC、DPI 查询）。
#[cfg(all(windows, target_env = "msvc"))]
const DELAY_LOADED_DLLS: [&str; 3] = ["user32.dll", "gdi32.dll", "shcore.dll"];
/// `/DELAYLOAD` 要的辅助库（MSVC 自带）。
#[cfg(all(windows, target_env = "msvc"))]
const DELAY_LOAD_HELPER_LIB: &str = "delayimp.lib";
/// 只给这个 bin 加延迟加载。
#[cfg(all(windows, target_env = "msvc"))]
const HOST_BIN: &str = "stabledge-host";

pub fn run() {
    #[cfg(all(windows, target_env = "msvc"))]
    windows_resources();
    #[cfg(all(windows, target_env = "msvc"))]
    delay_load_gui_dlls();
}

#[cfg(all(windows, target_env = "msvc"))]
fn delay_load_gui_dlls() {
    for dll in DELAY_LOADED_DLLS {
        println!("cargo:rustc-link-arg-bin={HOST_BIN}=/DELAYLOAD:{dll}");
    }
    println!("cargo:rustc-link-arg-bin={HOST_BIN}={DELAY_LOAD_HELPER_LIB}");
}

#[cfg(all(windows, target_env = "msvc"))]
fn windows_resources() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let manifest = dir.join(HOST_MANIFEST);
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");

    let icon = dir.join(HOST_ICON);
    println!("cargo:rerun-if-changed={}", icon.display());
    let version_text = std::env::var("CARGO_PKG_VERSION").unwrap_or_default();
    let version = win32_version(&version_text);
    let mut res = tauri_winres::WindowsResource::new();
    res.set_version_info(tauri_winres::VersionInfo::FILEVERSION, version);
    res.set_version_info(tauri_winres::VersionInfo::PRODUCTVERSION, version);
    res.set("FileVersion", &version_text);
    res.set("ProductVersion", &version_text);
    res.set("ProductName", PRODUCT_NAME);
    res.set("FileDescription", FILE_DESCRIPTION);
    res.set("OriginalFilename", ORIGINAL_FILENAME);
    res.set_icon_with_id(&icon.display().to_string(), ICON_RESOURCE_ID);
    if let Err(error) = res.compile() {
        println!("failed to compile the stabledge-host Windows resource: {error}");
        std::process::exit(1);
    }
}

/// `0.4.6` → `0x0000_0004_0006_0000`；预发布后缀（`-rc.1`）不进数字版本。
#[cfg(all(windows, target_env = "msvc"))]
fn win32_version(text: &str) -> u64 {
    let core = text.split(['-', '+']).next().unwrap_or_default();
    let mut version = 0u64;
    for (index, part) in core.split('.').take(VERSION_FIELDS).enumerate() {
        let field = part.parse::<u64>().unwrap_or(0) & u64::from(u16::MAX);
        let shift = VERSION_FIELD_BITS * (VERSION_FIELDS as u32 - index as u32);
        version |= field << shift;
    }
    version
}
