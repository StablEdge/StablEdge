//! 缩略图类：`IInitializeWithStream` 收流，`IThumbnailProvider` 出图。系统把它放在 dllhost
//! 隔离进程里跑（安装包不设 DisableProcessIsolation），崩了只死 dllhost，资源管理器回落 sdt.ico。

use crate::bitmap::create_bitmap;
use crate::budget::BudgetReader;
use crate::constants::{DISABLE_THUMBNAIL_VALUE, READ_BUDGET_BYTES};
use crate::guard::guard;
use crate::image::thumbnail_pixels;
use crate::module::ModuleRef;
use crate::settings::is_disabled;
use crate::stream::ComStream;
use std::cell::RefCell;
use windows::Win32::Foundation::{E_FAIL, E_NOTIMPL, E_POINTER, E_UNEXPECTED};
use windows::Win32::Graphics::Gdi::HBITMAP;
use windows::Win32::System::Com::IStream;
use windows::Win32::UI::Shell::PropertiesSystem::{
    IInitializeWithStream, IInitializeWithStream_Impl,
};
use windows::Win32::UI::Shell::{
    IThumbnailProvider, IThumbnailProvider_Impl, WTSAT_ARGB, WTSAT_UNKNOWN, WTS_ALPHATYPE,
};
use windows_core::{implement, Error, Ref, Result};

// 不声明 agile：对象里有 RefCell 和单元线程的 IStream，跨单元调用必须由 COM 走代理。
#[implement(IThumbnailProvider, IInitializeWithStream, Agile = false)]
pub struct ThumbnailProvider {
    stream: RefCell<Option<IStream>>,
    _module: ModuleRef,
}

impl ThumbnailProvider {
    pub fn new() -> Self {
        Self {
            stream: RefCell::new(None),
            _module: ModuleRef::new(),
        }
    }
}

impl IInitializeWithStream_Impl for ThumbnailProvider_Impl {
    fn Initialize(&self, pstream: Ref<'_, IStream>, _grfmode: u32) -> Result<()> {
        guard(|| {
            let stream = pstream.ok()?.clone();
            let mut slot = self
                .stream
                .try_borrow_mut()
                .map_err(|_| Error::from(E_UNEXPECTED))?;
            // 约定只初始化一次；重复调用说明调用方状态不对。
            if slot.is_some() {
                return Err(E_UNEXPECTED.into());
            }
            *slot = Some(stream);
            Ok(())
        })
    }
}

impl IThumbnailProvider_Impl for ThumbnailProvider_Impl {
    fn GetThumbnail(
        &self,
        cx: u32,
        phbmp: *mut HBITMAP,
        pdwalpha: *mut WTS_ALPHATYPE,
    ) -> Result<()> {
        guard(|| {
            if phbmp.is_null() || pdwalpha.is_null() {
                return Err(E_POINTER.into());
            }
            // SAFETY: 两个输出指针已判非空，由调用方提供；先清零，失败时调用方拿到的是空句柄。
            unsafe {
                phbmp.write(HBITMAP(std::ptr::null_mut()));
                pdwalpha.write(WTSAT_UNKNOWN);
            }
            if is_disabled(DISABLE_THUMBNAIL_VALUE) {
                return Err(E_NOTIMPL.into());
            }
            let stream = self
                .stream
                .try_borrow()
                .map_err(|_| Error::from(E_UNEXPECTED))?
                .clone()
                .ok_or(E_UNEXPECTED)?;
            let reader = BudgetReader::new(ComStream::new(stream), READ_BUDGET_BYTES);
            let pixels = thumbnail_pixels(reader, cx).map_err(|_| Error::from(E_FAIL))?;
            let bitmap = create_bitmap(&pixels)?;
            // SAFETY: 同上，指针非空；HBITMAP 的所有权从这里交给调用方。
            unsafe {
                phbmp.write(bitmap);
                pdwalpha.write(WTSAT_ARGB);
            }
            Ok(())
        })
    }
}
