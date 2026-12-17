//! 原生截图覆盖层用的取帧：GDI 读回的 BGRA 原样交出（只把 alpha 置为不透明）。
//!
//! 覆盖层把帧原样上传成 Direct2D 的 BGRA 位图，省掉整帧换序这一遍（4K 屏约 33 MB），
//! 这是 Alt+A 首帧耗时里能直接省下的一段。GDI 流程和 [`super::capture_monitor`] 共用。

use super::{blit_from, read_back, Monitor, BYTES_PER_PIXEL, OPAQUE_ALPHA};

/// 同 [`super::capture_monitor`]，但给自上而下、不透明的 BGRA 字节。
pub(crate) fn capture_monitor_bgra(monitor: &Monitor) -> Result<Vec<u8>, String> {
    let mut pixels = read_back(monitor.width, monitor.height, blit_from(monitor))?;
    force_opaque(&mut pixels);
    Ok(pixels)
}

/// 只把 alpha 置为不透明，通道顺序不动（屏幕位图的 alpha 不保证有意义）。
fn force_opaque(pixels: &mut [u8]) {
    for px in pixels.chunks_exact_mut(BYTES_PER_PIXEL) {
        px[3] = OPAQUE_ALPHA;
    }
}

#[cfg(test)]
mod tests {
    use super::force_opaque;

    #[test]
    fn force_opaque_keeps_channel_order() {
        let mut pixels = vec![1, 2, 3, 0, 250, 251, 252, 7];
        force_opaque(&mut pixels);
        assert_eq!(pixels, vec![1, 2, 3, 0xFF, 250, 251, 252, 0xFF]);
    }
}
