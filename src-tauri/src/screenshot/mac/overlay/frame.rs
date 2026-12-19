//! 一块屏的冻结帧：像素（取色、马赛克取平均色用）+ 同一份内存上的 CGImage（绘制用，不拷贝）。

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::Arc;

use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGBitmapInfo, CGColorRenderingIntent, CGDataProvider, CGImage};

use super::super::capture::{srgb, BGRA_BITMAP_INFO, BYTES_PER_PIXEL};
use crate::screenshot::engine::geometry::{Rect, Size};
use crate::screenshot::engine::mosaic::PixelSource;

const BITS_PER_COMPONENT: usize = 8;
const BITS_PER_PIXEL: usize = 32;

pub(super) struct Frame {
    /// sRGB 不透明 BGRA，行紧排。CGImage 的数据提供者另持一份 `Arc`，图像晚于本结构释放也安全。
    bgra: Arc<Vec<u8>>,
    image: CFRetained<CGImage>,
    size: Size,
}

/// 数据提供者释放时交回它持有的那份 `Arc`（可能在任意线程上调）。
unsafe extern "C-unwind" fn release(info: *mut c_void, _data: NonNull<c_void>, _size: usize) {
    // SAFETY: `info` 是 `Frame::new` 里 `Box::into_raw` 出来的 `Arc<Vec<u8>>`，只释放这一次。
    drop(unsafe { Box::from_raw(info.cast::<Arc<Vec<u8>>>()) });
}

impl Frame {
    pub(super) fn new(bgra: Vec<u8>, width: u32, height: u32) -> Result<Self, String> {
        let (w, h) = (width as usize, height as usize);
        let stride = w * BYTES_PER_PIXEL;
        if bgra.len() != stride * h || w == 0 || h == 0 {
            return Err("frame size does not match the display".to_owned());
        }
        let bgra = Arc::new(bgra);
        let info = Box::into_raw(Box::new(Arc::clone(&bgra)));
        // SAFETY: 数据指针来自 `info` 持有的那份 Arc，提供者活着它就活着；释放回调只交回 `info`。
        let provider = unsafe {
            CGDataProvider::with_data(info.cast(), bgra.as_ptr().cast(), bgra.len(), Some(release))
        };
        let Some(provider) = provider else {
            // SAFETY: 提供者没建成，回调不会被调，`info` 由这里收回。
            drop(unsafe { Box::from_raw(info) });
            return Err("frame data provider not created".to_owned());
        };
        let space = srgb()?;
        // SAFETY: 宽高、步长和数据长度一致（上面已查）；不用解码数组。
        let image = unsafe {
            CGImage::new(
                w,
                h,
                BITS_PER_COMPONENT,
                BITS_PER_PIXEL,
                stride,
                Some(&space),
                CGBitmapInfo(BGRA_BITMAP_INFO),
                Some(&provider),
                std::ptr::null(),
                false,
                CGColorRenderingIntent::RenderingIntentDefault,
            )
        }
        .ok_or("frame image not created")?;
        Ok(Self {
            bgra,
            image,
            size: Size {
                width: i32::try_from(width).map_err(|_| "display too wide")?,
                height: i32::try_from(height).map_err(|_| "display too tall")?,
            },
        })
    }

    pub(super) fn size(&self) -> Size {
        self.size
    }

    pub(super) fn pixels(&self) -> PixelSource<'_> {
        PixelSource {
            bgra: &self.bgra,
            size: self.size,
        }
    }

    /// 帧里 `src`（整屏物理像素，左上为原点）那一块；越界部分裁掉，裁空返回 `None`。
    pub(super) fn crop(&self, src: Rect) -> Option<CFRetained<CGImage>> {
        if src.width <= 0 || src.height <= 0 {
            return None;
        }
        let rect = CGRect::new(
            CGPoint::new(f64::from(src.x), f64::from(src.y)),
            CGSize::new(f64::from(src.width), f64::from(src.height)),
        );
        CGImage::with_image_in_rect(Some(&self.image), rect)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_share_their_pixels_with_the_image() {
        let bgra = vec![10, 20, 30, 255, 40, 50, 60, 255];
        let frame = Frame::new(bgra, 2, 1).unwrap();
        assert_eq!(
            frame.size(),
            Size {
                width: 2,
                height: 1
            }
        );
        let pixel = frame.pixels().pixel(1, 0).unwrap();
        assert_eq!((pixel.r, pixel.g, pixel.b), (60, 50, 40));
        let crop = frame
            .crop(Rect {
                x: 1,
                y: 0,
                width: 1,
                height: 1,
            })
            .unwrap();
        assert_eq!(CGImage::width(Some(&crop)), 1);
        assert!(frame
            .crop(Rect {
                x: 0,
                y: 0,
                width: 0,
                height: 1
            })
            .is_none());
        assert!(Frame::new(vec![0; 4], 2, 1).is_err());
    }
}
