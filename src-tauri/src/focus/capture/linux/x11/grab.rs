//! 从一个可绘制对象（根窗口、窗口的离屏 pixmap）上取一块矩形的像素，转成 RGBA。
//!
//! 整屏走 MIT-SHM（服务器直接写进共享内存，4K 一帧 33MB 不用过套接字），SHM 不可用或失败时退回
//! 普通 `GetImage`。共享内存段每次取帧现建现删，`IPC_RMID` 在服务器挂上以后立即打上，进程崩了也
//! 不会留下孤儿段。

use xcb::{shm, x};

use super::conn::Session;
use super::pixels::{self, PixelLayout};

const Z_PIXMAP: u8 = 2;

/// 按深度和 visual 找像素排法。visual 为 0（pixmap 没有 visual）或找不到时用该深度的第一个
/// TrueColor/DirectColor visual 的掩码，再不行用根 visual 的。
pub(super) fn layout_for(session: &Session, depth: u8, visual: x::Visualid) -> Option<PixelLayout> {
    let setup = session.conn.get_setup();
    let format = setup.pixmap_formats().iter().find(|f| f.depth() == depth)?;
    let screen = setup.roots().nth(session.screen_num)?;
    let mut fallback = None;
    let mut root_masks = None;
    let mut exact = None;
    for d in screen.allowed_depths() {
        for v in d.visuals() {
            let masks = (v.red_mask(), v.green_mask(), v.blue_mask());
            if v.visual_id() == session.root_visual {
                root_masks = Some(masks);
            }
            if d.depth() != depth {
                continue;
            }
            if visual != 0 && v.visual_id() == visual {
                exact = Some(masks);
            }
            let colorful = matches!(v.class(), x::VisualClass::TrueColor | x::VisualClass::DirectColor);
            if fallback.is_none() && colorful {
                fallback = Some(masks);
            }
        }
    }
    let (red_mask, green_mask, blue_mask) = exact.or(fallback).or(root_masks)?;
    Some(PixelLayout {
        bits_per_pixel: format.bits_per_pixel(),
        scanline_pad: format.scanline_pad(),
        msb_first: setup.image_byte_order() == x::ImageOrder::MsbFirst,
        red_mask,
        green_mask,
        blue_mask,
    })
}

/// 取帧失败：`gone` 表示目标已经没了（BadWindow / BadDrawable）。
#[derive(Debug)]
pub(super) struct GrabError {
    pub gone: bool,
    pub reason: String,
}

impl GrabError {
    pub(super) fn other(reason: impl Into<String>) -> Self {
        Self { gone: false, reason: reason.into() }
    }

    pub(super) fn from_xcb(context: &str, error: &xcb::Error) -> Self {
        Self {
            gone: super::conn::is_gone(error),
            reason: format!("{context}: {}", super::conn::describe(error)),
        }
    }
}

/// 普通 `GetImage`。`visual_hint` 给 pixmap 用（回包里 pixmap 的 visual 是 0）。
pub(super) fn get_image(
    session: &Session,
    drawable: x::Drawable,
    area: &pixels::Area,
    visual_hint: x::Visualid,
) -> Result<image::RgbaImage, GrabError> {
    let (x, y, width, height) = wire_area(area)?;
    let cookie = session.conn.send_request(&x::GetImage {
        format: x::ImageFormat::ZPixmap,
        drawable,
        x,
        y,
        width,
        height,
        plane_mask: u32::MAX,
    });
    let reply = session
        .conn
        .wait_for_reply(cookie)
        .map_err(|e| GrabError::from_xcb("GetImage", &e))?;
    let visual = if reply.visual() != 0 { reply.visual() } else { visual_hint };
    let layout = layout_for(session, reply.depth(), visual)
        .ok_or_else(|| GrabError::other(format!("no pixel layout for depth {}", reply.depth())))?;
    pixels::to_rgba(reply.data(), u32::from(width), u32::from(height), &layout)
        .map_err(GrabError::other)
}

fn wire_area(area: &pixels::Area) -> Result<(i16, i16, u16, u16), GrabError> {
    let bad = || GrabError::other(format!("area out of X range: {area:?}"));
    Ok((
        i16::try_from(area.x).map_err(|_| bad())?,
        i16::try_from(area.y).map_err(|_| bad())?,
        u16::try_from(area.width).ok().filter(|w| *w > 0).ok_or_else(bad)?,
        u16::try_from(area.height).ok().filter(|h| *h > 0).ok_or_else(bad)?,
    ))
}

/// 一段 System V 共享内存：挂在本进程上，析构时摘下（段本身挂上服务器后就打了删除标记）。
struct ShmSegment {
    id: i32,
    addr: *mut libc::c_void,
    size: usize,
    /// 已打过删除标记。只标一次：摘下以后段可能已被回收、号被别的段复用。
    removed: bool,
}

impl ShmSegment {
    fn create(size: usize) -> Option<Self> {
        // SAFETY: 标准 SysV 调用；失败返回 -1 / (void*)-1，下面逐一检查。
        unsafe {
            let id = libc::shmget(libc::IPC_PRIVATE, size, libc::IPC_CREAT | 0o600);
            if id < 0 {
                return None;
            }
            let addr = libc::shmat(id, std::ptr::null(), 0);
            if addr as isize == -1 {
                libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
                return None;
            }
            Some(Self {
                id,
                addr,
                size,
                removed: false,
            })
        }
    }

    fn mark_removed(&mut self) {
        if self.removed {
            return;
        }
        self.removed = true;
        // SAFETY: id 是本对象创建、此刻仍挂在本进程上的段；已挂上的进程仍可使用，
        // 最后一个摘下后内核回收。
        unsafe { libc::shmctl(self.id, libc::IPC_RMID, std::ptr::null_mut()) };
    }

    fn bytes(&self) -> &[u8] {
        // SAFETY: addr 指向本进程挂上的 size 字节；服务器写完、回包到了才读。
        unsafe { std::slice::from_raw_parts(self.addr as *const u8, self.size) }
    }
}

impl Drop for ShmSegment {
    fn drop(&mut self) {
        // 先标删除、再摘下：摘下之后这个号就不一定还是我们的段了。
        self.mark_removed();
        // SAFETY: addr 来自本对象的 shmat，只摘这一次。
        unsafe { libc::shmdt(self.addr) };
    }
}

/// MIT-SHM 取一块；任何一步不行返回 `None`，由调用方退回普通 `GetImage`。
pub(super) fn get_image_shm(
    session: &Session,
    drawable: x::Drawable,
    area: &pixels::Area,
    depth: u8,
) -> Option<Result<image::RgbaImage, GrabError>> {
    if !session.info.shm {
        return None;
    }
    let (x, y, width, height) = wire_area(area).ok()?;
    let layout = layout_for(session, depth, 0)?;
    let size = layout.stride(u32::from(width)).checked_mul(usize::from(height))?;
    let mut segment = ShmSegment::create(size)?;
    let conn = &session.conn;
    let seg: shm::Seg = conn.generate_id();
    let attached = conn.send_and_check_request(&shm::Attach {
        shmseg: seg,
        shmid: segment.id as u32,
        read_only: false,
    });
    segment.mark_removed();
    if let Err(error) = attached {
        tracing::debug!(?error, "focus x11 shm attach failed, using plain GetImage");
        return None;
    }
    let reply = conn.wait_for_reply(conn.send_request(&shm::GetImage {
        drawable,
        x,
        y,
        width,
        height,
        plane_mask: u32::MAX,
        format: Z_PIXMAP,
        shmseg: seg,
        offset: 0,
    }));
    let _ = conn.send_and_check_request(&shm::Detach { shmseg: seg });
    match reply {
        Ok(reply) => {
            let layout = layout_for(session, reply.depth(), reply.visual()).unwrap_or(layout);
            // 回包的深度和建段时估的不一样时段可能不够大，转不了就退回普通 GetImage。
            match pixels::to_rgba(segment.bytes(), u32::from(width), u32::from(height), &layout) {
                Ok(image) => Some(Ok(image)),
                Err(reason) => {
                    tracing::debug!(%reason, "focus x11 shm image unusable, using plain GetImage");
                    None
                }
            }
        }
        Err(error) => {
            let error = GrabError::from_xcb("ShmGetImage", &error);
            if error.gone {
                return Some(Err(error));
            }
            tracing::debug!(reason = %error.reason, "focus x11 shm get image failed, using plain GetImage");
            None
        }
    }
}
