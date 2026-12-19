//! macOS 实现：`NSWorkspace` 按屏读写桌面图片。
//!
//! macOS 没有「不要壁纸、露出背景色」这一档，所以纯色 = 把一张小的纯色 PNG 拉伸铺满每块屏。
//! 与 Windows 不同，这里的修改会落盘、重启后也还在，换回只能靠 [`super::BACKUP_FILE`]：
//! 应用退出时与下次启动时都会按它恢复。
//!
//! `NSScreen` 只能在主线程用；盯梢在后台线程调过来，统一经 `dispatch2::run_on_main` 转交。

use super::Backup;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{
    NSScreen, NSWorkspace, NSWorkspaceDesktopImageAllowClippingKey,
    NSWorkspaceDesktopImageScalingKey,
};
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};
use serde::{Deserialize, Serialize};

/// `NSImageScaleAxesIndependently`：不保比例拉满，小图就能铺满任意分辨率的屏。
const SCALE_AXES_INDEPENDENTLY: usize = 1;

const SOLID_FILE: &str = "focus-solid-wallpaper.png";

/// 一块屏换之前的桌面图片；按 `NSScreen.screens` 的顺序存进 [`Backup::wallpaper`]。
#[derive(Debug, Serialize, Deserialize)]
struct ScreenPicture {
    url: String,
    scaling: Option<usize>,
    clipping: Option<bool>,
}

fn number(
    options: &NSDictionary<NSString, AnyObject>,
    key: &NSString,
) -> Option<Retained<NSNumber>> {
    options.objectForKey(key)?.downcast::<NSNumber>().ok()
}

fn options(
    scaling: Option<usize>,
    clipping: Option<bool>,
) -> Retained<NSDictionary<NSString, AnyObject>> {
    let mut keys: Vec<&NSString> = Vec::new();
    let mut values: Vec<Retained<NSNumber>> = Vec::new();
    if let Some(scaling) = scaling {
        keys.push(unsafe { NSWorkspaceDesktopImageScalingKey });
        values.push(NSNumber::new_usize(scaling));
    }
    if let Some(clipping) = clipping {
        keys.push(unsafe { NSWorkspaceDesktopImageAllowClippingKey });
        values.push(NSNumber::new_bool(clipping));
    }
    let values: Vec<&AnyObject> = values.iter().map(|v| -> &AnyObject { v }).collect();
    NSDictionary::from_slices(&keys, &values)
}

fn set_picture(
    workspace: &NSWorkspace,
    screen: &NSScreen,
    url: &str,
    options: &NSDictionary<NSString, AnyObject>,
) -> Result<(), String> {
    let url = NSURL::URLWithString(&NSString::from_str(url))
        .ok_or_else(|| format!("壁纸地址无效：{url}"))?;
    unsafe { workspace.setDesktopImageURL_forScreen_options_error(&url, screen, options) }
        .map_err(|e| format!("设置壁纸失败：{}", e.localizedDescription()))
}

pub(super) fn current() -> Result<Backup, String> {
    let pictures = dispatch2::run_on_main(|mtm| {
        let workspace = NSWorkspace::sharedWorkspace();
        NSScreen::screens(mtm)
            .iter()
            .map(|screen| {
                let options = workspace.desktopImageOptionsForScreen(&screen);
                let read = |key: &NSString| options.as_deref().and_then(|o| number(o, key));
                ScreenPicture {
                    url: workspace
                        .desktopImageURLForScreen(&screen)
                        .and_then(|url| url.absoluteString())
                        .map(|url| url.to_string())
                        .unwrap_or_default(),
                    scaling: read(unsafe { NSWorkspaceDesktopImageScalingKey })
                        .map(|n| n.unsignedIntegerValue()),
                    clipping: read(unsafe { NSWorkspaceDesktopImageAllowClippingKey })
                        .map(|n| n.boolValue()),
                }
            })
            .collect::<Vec<_>>()
    });
    if pictures.is_empty() {
        return Err("读取当前壁纸失败：没有找到显示器".to_owned());
    }
    Ok(Backup {
        wallpaper: serde_json::to_string(&pictures).map_err(|e| format!("备份壁纸失败：{e}"))?,
        background: 0,
    })
}

pub(super) fn apply_solid(rgb: [u8; 3]) -> Result<(), String> {
    let path = super::backup_path().with_file_name(SOLID_FILE);
    image::RgbImage::from_pixel(16, 16, image::Rgb(rgb))
        .save(&path)
        .map_err(|e| format!("生成纯色壁纸失败：{e}"))?;
    let url = url::Url::from_file_path(&path)
        .map_err(|()| format!("纯色壁纸路径无效：{}", path.display()))?
        .to_string();
    dispatch2::run_on_main(move |mtm| {
        let workspace = NSWorkspace::sharedWorkspace();
        let options = options(Some(SCALE_AXES_INDEPENDENTLY), Some(true));
        NSScreen::screens(mtm)
            .iter()
            .try_for_each(|screen| set_picture(&workspace, &screen, &url, &options))
    })
}

pub(super) fn restore(backup: &Backup) -> Result<(), String> {
    let pictures: Vec<ScreenPicture> =
        serde_json::from_str(&backup.wallpaper).map_err(|e| format!("壁纸备份无法解析：{e}"))?;
    dispatch2::run_on_main(move |mtm| {
        let workspace = NSWorkspace::sharedWorkspace();
        // 专注期间接了新屏：多出来的屏按最后一块的原壁纸恢复。
        for (index, screen) in NSScreen::screens(mtm).iter().enumerate() {
            let Some(picture) = pictures.get(index).or(pictures.last()) else {
                break;
            };
            if picture.url.is_empty() {
                continue;
            }
            let options = options(picture.scaling, picture.clipping);
            set_picture(&workspace, &screen, &picture.url, &options)?;
        }
        Ok(())
    })
}
