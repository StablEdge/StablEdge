//! PipeWire 流的回调：状态变化、格式协商（报 Buffers 与 VideoCrop）、来帧时拷最新一帧。
//! 都跑在流线程的主循环上，结果写进父模块的 `Shared`。

use std::sync::Mutex;

use pipewire as pw;
use pw::main_loop::MainLoopRc;
use pw::spa;
use pw::stream::{Stream, StreamState};
use spa::buffer::meta::MetaVideoCrop;
use spa::buffer::{ChunkFlags, DataType};
use spa::param::format::{MediaSubtype, MediaType};
use spa::param::video::VideoInfoRaw;
use spa::param::ParamType;
use spa::pod::Pod;

use super::super::format::{self, FrameGeometry, PixelLayout};
use super::super::params;
use super::{lock, mark_ended, PackedFrame, Shared};

/// 协商下来的格式（只记我们认得的）。
#[derive(Debug, Clone, Copy)]
pub(super) struct Negotiated {
    layout: PixelLayout,
    width: u32,
    height: u32,
}

pub(super) fn end(shared: &Mutex<Shared>, mainloop: &MainLoopRc, reason: String) {
    mark_ended(shared, reason);
    mainloop.quit();
}

pub(super) fn on_state(
    shared: &Mutex<Shared>,
    mainloop: &MainLoopRc,
    old: &StreamState,
    new: StreamState,
) {
    tracing::debug!(?old, ?new, "focus portal: stream state");
    match new {
        StreamState::Error(message) => end(shared, mainloop, format!("stream error: {message}")),
        StreamState::Unconnected if *old != StreamState::Unconnected => {
            end(shared, mainloop, "stream disconnected".to_owned());
        }
        _ => {}
    }
}

pub(super) fn on_param(
    stream: &Stream,
    negotiated: &mut Option<Negotiated>,
    id: u32,
    param: Option<&Pod>,
    shared: &Mutex<Shared>,
) {
    let Some(param) = param.filter(|_| id == ParamType::Format.as_raw()) else {
        return;
    };
    let Ok((media_type, media_subtype)) = spa::param::format_utils::parse_format(param) else {
        return;
    };
    if media_type != MediaType::Video || media_subtype != MediaSubtype::Raw {
        return;
    }
    let mut info = VideoInfoRaw::new();
    if let Err(e) = info.parse(param) {
        *negotiated = None;
        lock(shared).problem = Some(format!("parse video format: {e}"));
        return;
    }
    let Some(layout) = format::layout_for(info.format()) else {
        *negotiated = None;
        lock(shared).problem = Some(format!("unsupported pixel format {:?}", info.format()));
        return;
    };
    let size = info.size();
    *negotiated = Some(Negotiated {
        layout,
        width: size.width,
        height: size.height,
    });
    tracing::info!(
        ?layout,
        width = size.width,
        height = size.height,
        "focus portal: format negotiated"
    );

    // 格式定了再报缓冲要求：只要 MemFd / MemPtr，生产端就不会给 DMA-BUF；同时要 VideoCrop。
    let built = params::after_format();
    let mut pods: Vec<&Pod> = built.iter().filter_map(|b| Pod::from_bytes(b)).collect();
    if let Err(e) = stream.update_params(&mut pods) {
        tracing::warn!(error = %e, "focus portal: update buffer params failed");
    }
}

pub(super) fn on_process(stream: &Stream, negotiated: Option<&Negotiated>, shared: &Mutex<Shared>) {
    // 排着的缓冲全取出来只留最后一个：处理慢了就直接跳到最新画面（被换下的缓冲 drop 时还回去）。
    let mut latest = None;
    while let Some(buffer) = stream.dequeue_buffer() {
        latest = Some(buffer);
    }
    let (Some(mut buffer), Some(negotiated)) = (latest, negotiated) else {
        return;
    };
    // 窗口流的帧按显示器大小给，窗口只占其中一块（其余透明），那一块写在 VideoCrop 里；
    // 裁剪区不合法（为空、越出整帧）时照整帧拷。
    let crop = buffer
        .find_meta::<MetaVideoCrop>()
        .map(|meta| (meta.meta_region().position(), meta.meta_region().size()));
    let Some(data) = buffer.datas_mut().first_mut() else {
        return;
    };
    let data_type = data.type_();
    if data_type != DataType::MemFd && data_type != DataType::MemPtr {
        lock(shared).problem = Some(format!("unsupported buffer type {data_type:?}"));
        return;
    }
    let chunk = data.chunk();
    let (offset, size, stride) = (chunk.offset(), chunk.size(), chunk.stride());
    // size 为 0 是只更新了元数据的空帧；标了损坏的也不要：都留着上一帧。
    if size == 0 || chunk.flags().contains(ChunkFlags::CORRUPTED) {
        return;
    }
    let Some(bytes) = data.data() else {
        return;
    };
    let valid = (offset as usize)
        .saturating_add(size as usize)
        .min(bytes.len());
    let geometry = FrameGeometry::new(negotiated.width, negotiated.height, offset, stride)
        .and_then(|geometry| geometry.check(valid).map(|()| geometry));
    let geometry = match geometry {
        Ok(geometry) => crop
            .and_then(|(at, size)| geometry.cropped(at.x, at.y, size.width, size.height))
            .unwrap_or(geometry),
        Err(e) => {
            lock(shared).problem = Some(e.to_string());
            return;
        }
    };
    let mut guard = lock(shared);
    // 复用上一帧的内存：屏幕帧一帧几十 MB，每帧新分配会让内存来回涨落。上面已校验过，下面不会失败。
    let mut packed = guard.frame.take().map(|f| f.bytes).unwrap_or_default();
    match format::pack_rows(&bytes[..valid], &geometry, &mut packed) {
        Ok(()) => {
            guard.frame = Some(PackedFrame {
                layout: negotiated.layout,
                width: geometry.width(),
                height: geometry.height(),
                bytes: packed,
            });
            guard.problem = None;
        }
        Err(e) => guard.problem = Some(e.to_string()),
    }
}
