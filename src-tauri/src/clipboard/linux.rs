//! Linux 图形版：经 GTK 主线程读系统剪贴板（CLIPBOARD 选区）里复制的文件和图片。
//!
//! GTK 只能在主线程上用，而读剪贴板的宿主命令跑在阻塞线程池里。这里把读取挂到默认主上下文的
//! 空闲回调上（`glib::idle_add_once`，由 GTK 主循环在主线程上派发），按目标格式依次异步请求
//! （`request_contents`，不开嵌套主循环），结果经通道送回，阻塞线程限时等待。
//! 因此**不能在主线程上调用**：主线程等自己，只会一直等到超时。
//!
//! - 文件：文件管理器复制时放的 `text/uri-list` / `x-special/gnome-copied-files`，解析见
//!   [`super::uri_list`]；交给与 Windows CF_HDROP 同一条路径流程；
//! - 图片：截图、浏览器「复制图片」放的 `image/png`，按一个附件交给虚拟文件的 sink。

use super::constants::VIRTUAL_PASTE_MAX_FILE_BYTES;
use super::types::{VirtualPasteSkipReason, VirtualRead};
use gtk::{gdk, glib};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

/// 文件列表的目标格式，按优先级：通用的 uri-list 在前，GNOME 文件管理器的专用格式兜底。
const FILE_LIST_TARGETS: &[&str] = &["text/uri-list", "x-special/gnome-copied-files"];
/// 图片的目标格式；属主是 GTK 程序时，别种位图也由 GTK 转成 PNG 提供。
const IMAGE_TARGETS: &[&str] = &["image/png"];
/// 粘贴的图片存成附件时用的文件名，与前端截图粘贴的 `pasted-image` 前缀一致。
const PASTED_IMAGE_NAME: &str = "pasted-image.png";
/// 等主线程读完的上限：剪贴板属主不应答（程序卡死）时，粘贴不会一直挂着。
const READ_TIMEOUT: Duration = Duration::from_secs(2);

/// 一次请求的结果：`None` 表示所有目标格式都没有内容。
type Fetched = Option<Vec<u8>>;

/// 读剪贴板里复制的文件路径；剪贴板里不是文件列表时返回空 Vec。
pub(super) fn read_file_paths() -> std::io::Result<Vec<PathBuf>> {
    Ok(fetch_first(FILE_LIST_TARGETS)?
        .map(|bytes| super::uri_list::parse_file_uris(&bytes))
        .unwrap_or_default())
}

/// 读剪贴板里的图片，按一个附件交给 `sink`；没有图片时 `found == false`。
///
/// 超过单文件上限记为 [`VirtualPasteSkipReason::TooLarge`]，`sink` 失败记为 `Unreadable`。
pub(super) fn read_image<T, F>(mut sink: F) -> std::io::Result<VirtualRead<T>>
where
    F: FnMut(&str, Vec<u8>) -> Result<T, ()>,
{
    let Some(bytes) = fetch_first(IMAGE_TARGETS)? else {
        return Ok(VirtualRead::absent());
    };
    let mut read = VirtualRead {
        found: true,
        items: Vec::new(),
        skipped: Vec::new(),
    };
    if bytes.len() as u64 > VIRTUAL_PASTE_MAX_FILE_BYTES {
        read.skipped.push(VirtualPasteSkipReason::TooLarge);
        return Ok(read);
    }
    match sink(PASTED_IMAGE_NAME, bytes) {
        Ok(item) => read.items.push(item),
        Err(()) => read.skipped.push(VirtualPasteSkipReason::Unreadable),
    }
    Ok(read)
}

/// 在主线程上按顺序请求 `targets`，返回第一个有内容的格式的字节。
fn fetch_first(targets: &'static [&'static str]) -> std::io::Result<Fetched> {
    let (tx, rx) = mpsc::channel::<Fetched>();
    glib::idle_add_once(move || {
        request_in_order(gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD), targets, tx);
    });
    rx.recv_timeout(READ_TIMEOUT).map_err(|error| match error {
        mpsc::RecvTimeoutError::Timeout => {
            std::io::Error::new(std::io::ErrorKind::TimedOut, "clipboard read timed out")
        }
        mpsc::RecvTimeoutError::Disconnected => {
            std::io::Error::other("clipboard read callback dropped")
        }
    })
}

/// 主线程上：请求 `targets` 的第一个；属主不提供该格式时 GTK 回的长度不为正，接着请求下一个。
/// 超时后接收端已丢弃，`send` 失败直接忽略。
fn request_in_order(
    clipboard: gtk::Clipboard,
    targets: &'static [&'static str],
    tx: mpsc::Sender<Fetched>,
) {
    let Some((first, rest)) = targets.split_first() else {
        let _ = tx.send(None);
        return;
    };
    clipboard.request_contents(&gdk::Atom::intern(first), move |clipboard, data| {
        if data.length() > 0 {
            let _ = tx.send(Some(data.data()));
        } else {
            request_in_order(clipboard.clone(), rest, tx);
        }
    });
}
