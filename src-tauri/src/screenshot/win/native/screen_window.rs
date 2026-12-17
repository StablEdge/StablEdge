//! 一块屏的覆盖窗口及其冻结帧、马赛克缓存、渲染目标。

use std::cell::RefCell;
use std::sync::Arc;

use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Direct2D::Common::D2D_SIZE_U;

use super::constants::BYTES_PER_PIXEL;
use super::d2d::{self, Graphics, Surface};
use crate::screen_capture::Monitor;
use crate::screenshot::engine::geometry::Size;
use crate::screenshot::engine::mosaic::{ColorCache, PixelSource};

pub(super) struct ScreenWindow {
    pub(super) hwnd: HWND,
    pub(super) monitor: Monitor,
    /// 整屏冻结帧（不透明 BGRA），和账本共用。
    pub(super) frame: Arc<Vec<u8>>,
    /// 马赛克格子平均色：同一帧只算一次，预览和导出共用。
    pub(super) mosaic_cache: RefCell<ColorCache>,
    /// 渲染目标：第一次画时建，设备丢失后丢掉重建。
    pub(super) surface: Option<Surface>,
}

impl ScreenWindow {
    pub(super) fn new(hwnd: HWND, monitor: Monitor, frame: Arc<Vec<u8>>) -> Self {
        Self {
            hwnd,
            monitor,
            frame,
            mosaic_cache: RefCell::new(ColorCache::new()),
            surface: None,
        }
    }

    pub(super) fn size(&self) -> Size {
        Size {
            width: i32::try_from(self.monitor.width).unwrap_or(i32::MAX),
            height: i32::try_from(self.monitor.height).unwrap_or(i32::MAX),
        }
    }

    pub(super) fn pixels(&self) -> PixelSource<'_> {
        PixelSource {
            bgra: &self.frame,
            size: self.size(),
        }
    }

    /// 没有渲染目标时建一个；建不出来返回 `None`（记一笔，这次不画）。
    pub(super) fn ensure_surface(&mut self, gfx: &Graphics) -> Option<&Surface> {
        if self.surface.is_none() {
            match self.create_surface(gfx) {
                Ok(surface) => self.surface = Some(surface),
                Err(error) => {
                    tracing::warn!(%error, "screenshot overlay surface not created");
                    return None;
                }
            }
        }
        self.surface.as_ref()
    }

    fn create_surface(&self, gfx: &Graphics) -> Result<Surface, String> {
        let size = D2D_SIZE_U {
            width: self.monitor.width,
            height: self.monitor.height,
        };
        let pitch = u32::try_from(BYTES_PER_PIXEL)
            .ok()
            .and_then(|bytes| self.monitor.width.checked_mul(bytes))
            .ok_or("monitor too wide")?;
        d2d::create_surface(gfx, self.hwnd, size, &self.frame, pitch)
            .map_err(|error| error.to_string())
    }
}
