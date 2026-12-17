//! Direct2D 资源：工厂、屏上的 HWND 渲染目标、冻结帧位图、画刷。按指令作画见 [`super::draw`]。
//!
//! 两种目标都固定 96 DPI（DIP = 物理像素），冻结帧一律最近邻、源和目标同尺寸，像素原样落下。
//! 工厂只在覆盖层 UI 线程上用（单线程工厂）；排字见 [`super::text`]。

use windows::core::{IUnknown, Result};
use windows::Win32::Foundation::{D2DERR_RECREATE_TARGET, HWND};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE, D2D1_ALPHA_MODE_IGNORE, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_RECT_F,
    D2D_SIZE_U,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Bitmap, ID2D1Factory, ID2D1HwndRenderTarget, ID2D1RenderTarget,
    ID2D1SolidColorBrush, D2D1_BITMAP_PROPERTIES, D2D1_FACTORY_TYPE_SINGLE_THREADED,
    D2D1_FEATURE_LEVEL_DEFAULT, D2D1_HWND_RENDER_TARGET_PROPERTIES,
    D2D1_PRESENT_OPTIONS_IMMEDIATELY, D2D1_RENDER_TARGET_PROPERTIES,
    D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_RENDER_TARGET_USAGE_NONE,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Imaging::{CLSID_WICImagingFactory, IWICImagingFactory};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};

use super::constants::RENDER_DPI;
use super::shapes::Strokes;
use super::text::Text;
use crate::screenshot::engine::geometry::RectF;
use crate::screenshot::engine::painter::Color;

/// 颜色通道满值（`u8` → 0..=1）。
const CHANNEL_MAX: f32 = 255.0;

/// 覆盖层一次会话用的图形工厂、排字与线型缓存。
pub(super) struct Graphics {
    pub(super) d2d: ID2D1Factory,
    pub(super) wic: IWICImagingFactory,
    pub(super) text: Text,
    pub(super) strokes: Strokes,
}

impl Graphics {
    /// 建工厂。调用线程已经进了 COM 单线程套间（WIC 要）。
    pub(super) fn new(locale: &str) -> Result<Self> {
        // SAFETY: 都是创建系统工厂的调用，参数是常量，返回的接口由 windows crate 管引用计数。
        let (d2d, wic) = unsafe {
            (
                D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?,
                CoCreateInstance(
                    &CLSID_WICImagingFactory,
                    None::<&IUnknown>,
                    CLSCTX_INPROC_SERVER,
                )?,
            )
        };
        Ok(Self {
            d2d,
            wic,
            text: Text::new(locale)?,
            strokes: Strokes::default(),
        })
    }
}

/// 一块屏的渲染目标，和跟着它走的冻结帧位图、画刷（目标丢了一起重建）。
pub(super) struct Surface {
    pub(super) target: ID2D1HwndRenderTarget,
    pub(super) frame: ID2D1Bitmap,
    /// 唯一一支画刷：每个指令用 SetColor 换色，拖动时每帧不再新建十几个画刷。
    pub(super) brush: ID2D1SolidColorBrush,
}

/// 一次绘制用到的位图与画刷。`origin` 是 `frame` 左上角在整屏冻结帧里的坐标
/// （屏上是 (0,0)，导出是选区左上角）。
pub(super) struct Canvas<'a> {
    pub(super) frame: &'a ID2D1Bitmap,
    pub(super) origin: (i32, i32),
    pub(super) brush: &'a ID2D1SolidColorBrush,
}

pub(super) fn target_properties(alpha: D2D1_ALPHA_MODE) -> D2D1_RENDER_TARGET_PROPERTIES {
    D2D1_RENDER_TARGET_PROPERTIES {
        r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: alpha,
        },
        dpiX: RENDER_DPI,
        dpiY: RENDER_DPI,
        usage: D2D1_RENDER_TARGET_USAGE_NONE,
        minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
    }
}

/// 给窗口建渲染目标，并把整屏冻结帧传成位图。
pub(super) fn create_surface(
    gfx: &Graphics,
    hwnd: HWND,
    size: D2D_SIZE_U,
    frame: &[u8],
    pitch: u32,
) -> Result<Surface> {
    let hwnd_props = D2D1_HWND_RENDER_TARGET_PROPERTIES {
        hwnd,
        pixelSize: size,
        // 不等垂直同步：覆盖层只在输入时重画，DWM 合成本身不撕裂，等同步只会让首帧和拖动变慢。
        presentOptions: D2D1_PRESENT_OPTIONS_IMMEDIATELY,
    };
    // SAFETY: 属性结构在调用期间有效；hwnd 是本线程建的、还活着的覆盖窗口。
    let target = unsafe {
        gfx.d2d
            .CreateHwndRenderTarget(&target_properties(D2D1_ALPHA_MODE_IGNORE), &hwnd_props)?
    };
    let frame = frame_bitmap(&target, size, frame, pitch)?;
    let brush = solid_brush(&target)?;
    Ok(Surface {
        target,
        frame,
        brush,
    })
}

/// 建一支画刷（颜色画时再设）。
pub(super) fn solid_brush(target: &ID2D1RenderTarget) -> Result<ID2D1SolidColorBrush> {
    // SAFETY: 颜色结构在调用期间有效。
    unsafe { target.CreateSolidColorBrush(&D2D1_COLOR_F::default(), None) }
}

/// 把冻结帧（或它的一块）传成位图。调用方保证 `pixels` 至少覆盖 `size` 行、每行 `pitch` 字节
/// （最后一行只需宽度 × 4）。
pub(super) fn frame_bitmap(
    target: &ID2D1RenderTarget,
    size: D2D_SIZE_U,
    pixels: &[u8],
    pitch: u32,
) -> Result<ID2D1Bitmap> {
    let props = D2D1_BITMAP_PROPERTIES {
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: D2D1_ALPHA_MODE_IGNORE,
        },
        dpiX: RENDER_DPI,
        dpiY: RENDER_DPI,
    };
    // SAFETY: 调用方保证 `pixels` 覆盖 `size` × `pitch`；D2D 在调用内把像素拷进位图，不留指针。
    unsafe { target.CreateBitmap(size, Some(pixels.as_ptr().cast()), pitch, &props) }
}

/// 渲染目标丢了（显卡重置、远程桌面切换）：丢掉目标和位图，下次重画时重建。
pub(super) fn is_target_lost(error: &windows::core::Error) -> bool {
    error.code() == D2DERR_RECREATE_TARGET
}

/// 把唯一的画刷换成这个颜色。D2D 在每次绘制调用时就记下画刷当时的颜色，换色不影响已画的指令。
pub(super) fn tint(brush: &ID2D1SolidColorBrush, color: Color) -> &ID2D1SolidColorBrush {
    let color = D2D1_COLOR_F {
        r: f32::from(color.r) / CHANNEL_MAX,
        g: f32::from(color.g) / CHANNEL_MAX,
        b: f32::from(color.b) / CHANNEL_MAX,
        a: color.a,
    };
    // SAFETY: 颜色结构在调用期间有效；画刷属于本线程独占的渲染目标。
    unsafe { brush.SetColor(&color) };
    brush
}

pub(super) fn d2d_rect(rect: RectF) -> D2D_RECT_F {
    D2D_RECT_F {
        left: rect.x,
        top: rect.y,
        right: rect.x + rect.width,
        bottom: rect.y + rect.height,
    }
}
