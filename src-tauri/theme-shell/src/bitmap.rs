//! 把 `Pixels` 拷进一张 32 位自顶向下 DIB。句柄所有权交给资源管理器。

use crate::constants::{BYTES_PER_PIXEL, DIB_BITS_PER_PIXEL, DIB_PLANES};
use crate::image::Pixels;
use std::ffi::c_void;
use windows::Win32::Foundation::{E_INVALIDARG, E_OUTOFMEMORY};
use windows::Win32::Graphics::Gdi::{
    CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows_core::{Error, Result};

pub fn create_bitmap(pixels: &Pixels) -> Result<HBITMAP> {
    let width = i32::try_from(pixels.width).map_err(|_| Error::from(E_INVALIDARG))?;
    let height = i32::try_from(pixels.height).map_err(|_| Error::from(E_INVALIDARG))?;
    let expected = (pixels.width as usize)
        .checked_mul(pixels.height as usize)
        .and_then(|count| count.checked_mul(BYTES_PER_PIXEL));
    if width == 0 || height == 0 || expected != Some(pixels.bgra.len()) {
        return Err(E_INVALIDARG.into());
    }
    let header_size = u32::try_from(std::mem::size_of::<BITMAPINFOHEADER>())
        .map_err(|_| Error::from(E_INVALIDARG))?;
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: header_size,
            biWidth: width,
            // 负高度 = 自顶向下，和 `Pixels` 的行序一致。
            biHeight: -height,
            biPlanes: DIB_PLANES,
            biBitCount: DIB_BITS_PER_PIXEL,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    // SAFETY: `info` 完整初始化；`bits` 是本地变量，由系统写入像素区地址；不传 DC 和文件映射。
    let bitmap = unsafe { CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) }?;
    if bits.is_null() {
        // SAFETY: `bitmap` 刚创建、还没交出去，删除后不再使用。
        let _ = unsafe { DeleteObject(bitmap.into()) };
        return Err(E_OUTOFMEMORY.into());
    }
    // SAFETY: CreateDIBSection 成功时 `bits` 指向 width×height×4 字节的可写像素区，
    // 上面已核对 `pixels.bgra` 正好这么长；两块内存互不重叠。
    unsafe {
        std::ptr::copy_nonoverlapping(pixels.bgra.as_ptr(), bits.cast::<u8>(), pixels.bgra.len());
    }
    Ok(bitmap)
}
