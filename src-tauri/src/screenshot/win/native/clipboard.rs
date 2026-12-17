//! 把结果写进系统剪贴板：CF_DIB（BI_RGB、32 位、自下而上）+ 注册格式 "PNG"，和 Chromium 写图的方式一样。
//!
//! DIB 不带 alpha 通道语义（BI_RGB 的第 4 字节按规范是保留位），有的程序把 BI_BITFIELDS/带 alpha 的 DIB
//! 读成全透明；PNG 给支持它的程序（Office、浏览器）拿无损原图。

use windows::core::w;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
use windows::Win32::Graphics::Gdi::BI_RGB;
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::{CF_DIB, CF_UNICODETEXT};

use super::constants::BYTES_PER_PIXEL;

/// `BITMAPINFOHEADER` 的字节数。
const DIB_HEADER_BYTES: u32 = 40;
const DIB_PLANES: u16 = 1;
const DIB_BITS_PER_PIXEL: u16 = 32;
/// BI_RGB 的第 4 字节是保留位，按惯例写满，免得个别程序当 alpha 读成透明。
const RESERVED_BYTE: u8 = u8::MAX;
const ALPHA_AT: usize = 3;
/// 头里不填的四项：水平、垂直分辨率，调色板用到的颜色数、重要颜色数。
const UNUSED_HEADER_FIELDS: usize = 4;

/// 打包 CF_DIB：`BITMAPINFOHEADER` + 自下而上的 32 位像素（正高度，兼容性最好）。
pub(super) fn pack_dib(width: u32, height: u32, bgra: &[u8]) -> Option<Vec<u8>> {
    let stride = width as usize * BYTES_PER_PIXEL;
    let image_bytes = stride.checked_mul(height as usize)?;
    if bgra.len() != image_bytes {
        return None;
    }
    let mut dib = Vec::with_capacity(DIB_HEADER_BYTES as usize + image_bytes);
    dib.extend_from_slice(&DIB_HEADER_BYTES.to_le_bytes());
    dib.extend_from_slice(&i32::try_from(width).ok()?.to_le_bytes());
    dib.extend_from_slice(&i32::try_from(height).ok()?.to_le_bytes());
    dib.extend_from_slice(&DIB_PLANES.to_le_bytes());
    dib.extend_from_slice(&DIB_BITS_PER_PIXEL.to_le_bytes());
    dib.extend_from_slice(&BI_RGB.0.to_le_bytes());
    dib.extend_from_slice(&u32::try_from(image_bytes).ok()?.to_le_bytes());
    for _ in 0..UNUSED_HEADER_FIELDS {
        dib.extend_from_slice(&0u32.to_le_bytes());
    }
    for row in bgra.chunks_exact(stride.max(1)).rev() {
        let at = dib.len();
        dib.extend_from_slice(row);
        for pixel in dib[at..].chunks_exact_mut(BYTES_PER_PIXEL) {
            pixel[ALPHA_AT] = RESERVED_BYTE;
        }
    }
    Some(dib)
}

/// 写剪贴板。`owner` 是本线程还活着的覆盖窗口（剪贴板要求有主窗口，传空会让写入失败）。
pub(super) fn write(owner: HWND, dib: &[u8], png: &[u8]) -> Result<(), String> {
    // SAFETY: owner 是本线程还活着的窗口；打开之后不论成败都会关闭。
    unsafe { OpenClipboard(Some(owner)) }.map_err(|error| error.to_string())?;
    // SAFETY: 剪贴板已由本线程打开。
    let png_format = unsafe { RegisterClipboardFormatW(w!("PNG")) };
    // SAFETY: 同上。
    let written = unsafe { EmptyClipboard() }
        .map_err(|error| error.to_string())
        .and_then(|()| put(CF_DIB.0.into(), dib))
        .and_then(|()| put(png_format, png));
    // SAFETY: 和上面的 OpenClipboard 成对。
    if let Err(error) = unsafe { CloseClipboard() } {
        tracing::debug!(%error, "clipboard not closed");
    }
    written
}

/// 写一段文字（放大镜按 C 复制的颜色值）。CF_UNICODETEXT 要 UTF-16、NUL 结尾。
pub(super) fn write_text(owner: HWND, text: &str) -> Result<(), String> {
    let bytes: Vec<u8> = text
        .encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(u16::to_le_bytes)
        .collect();
    // SAFETY: owner 是本线程还活着的窗口；打开之后不论成败都会关闭。
    unsafe { OpenClipboard(Some(owner)) }.map_err(|error| error.to_string())?;
    // SAFETY: 剪贴板已由本线程打开。
    let written = unsafe { EmptyClipboard() }
        .map_err(|error| error.to_string())
        .and_then(|()| put(CF_UNICODETEXT.0.into(), &bytes));
    // SAFETY: 和上面的 OpenClipboard 成对。
    if let Err(error) = unsafe { CloseClipboard() } {
        tracing::debug!(%error, "clipboard not closed");
    }
    written
}

/// 拷一块全局内存交给剪贴板（调用方已打开剪贴板）。
fn put(format: u32, bytes: &[u8]) -> Result<(), String> {
    if format == 0 {
        return Err("clipboard format not registered".to_owned());
    }
    // SAFETY: 申请一块可移动全局内存，大小就是要写的字节数。
    let memory =
        unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) }.map_err(|error| error.to_string())?;
    // SAFETY: memory 是刚申请的块。
    let target = unsafe { GlobalLock(memory) };
    if target.is_null() {
        free(memory);
        return Err("clipboard memory not locked".to_owned());
    }
    // SAFETY: target 指向至少 bytes.len() 字节的已锁定内存，和 bytes 不重叠。
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), target.cast::<u8>(), bytes.len()) };
    // SAFETY: 和上面的 GlobalLock 成对。锁计数归零时它也报「失败」（错误码为 0），不看返回值。
    let _ = unsafe { GlobalUnlock(memory) };
    // SAFETY: 成功后这块内存归系统所有，不再碰；失败时仍归我们，自己释放。
    if let Err(error) = unsafe { SetClipboardData(format, Some(HANDLE(memory.0))) } {
        free(memory);
        return Err(error.to_string());
    }
    Ok(())
}

fn free(memory: HGLOBAL) {
    // SAFETY: memory 是本模块申请、没交给剪贴板的块。成功时系统返回空句柄，windows crate 会把它
    // 当成错误交回来，所以不看返回值。
    let _ = unsafe { GlobalFree(Some(memory)) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_a_bottom_up_32_bit_dib() {
        // 1 × 2：上一行蓝、下一行红，alpha 位故意给 0。
        let bgra = [255, 0, 0, 0, 0, 0, 255, 0];
        let dib = pack_dib(1, 2, &bgra).unwrap();
        assert_eq!(dib.len(), 40 + 8);
        assert_eq!(&dib[0..4], &40u32.to_le_bytes());
        assert_eq!(&dib[8..12], &2i32.to_le_bytes());
        assert_eq!(&dib[14..16], &32u16.to_le_bytes());
        assert_eq!(&dib[16..20], &0u32.to_le_bytes());
        // 自下而上：先下一行（红），再上一行（蓝）；保留字节写满。
        assert_eq!(&dib[40..], &[0, 0, 255, 255, 255, 0, 0, 255]);
    }

    #[test]
    fn rejects_a_buffer_of_the_wrong_size() {
        assert!(pack_dib(2, 2, &[0; 8]).is_none());
    }
}
