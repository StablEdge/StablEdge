//! Linux 的系统文件选择框：在 tao 的 GTK 主线程上建 `GtkFileChooserNative`，父窗口设为调用窗口。
//!
//! 为什么不用对话框插件（rfd 0.16 的 GTK3 后端）：
//! - 它建框时父窗口传空指针（插件也只在 Windows / macOS 上 `set_parent`），框不压在调用窗口上、
//!   不在它上面居中、也不是模态，被别的窗口一挡就找不到（补录 #14）；
//! - 它第一次弹框时另起一条线程 `gtk_init_check` 后一直 `gtk_main_iteration`，和 tao 的主线程
//!   轮流占用同一个默认主循环：框里和主窗口的 GTK 事件会被随机派到那条线程上处理，而 GTK 不是
//!   线程安全的。路径栏输入后回车不生效按推断出在这里（待实测）。
//!
//! 这里所有 GTK 调用都在主线程（`run_on_main_thread`）上做，选择结果经 oneshot 交回 async 命令。
//! 没有 GTK_USE_PORTAL 等环境时 GtkFileChooserNative 在进程内建 GtkFileChooserDialog，
//! 有 portal 时交给 xdg-desktop-portal，两种情况 GTK 都按父窗口摆放。

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use gtk::glib;
use gtk::prelude::*;
use gtk::{FileChooserAction, FileChooserNative, FileFilter, ResponseType};
use tauri::{AppHandle, Runtime, Window};
use tokio::sync::oneshot;

use super::{extension_patterns, initial_location, NativeFileDialogKind, NativeFileDialogRequest};

/// 选择结果：取消为 `None`。
type Picked = Option<Vec<PathBuf>>;

/// 在主线程上弹框并等用户选完。`parent` 为空时不设父窗口。
pub(super) async fn pick<R: Runtime>(
    app: &AppHandle<R>,
    parent: Option<Window<R>>,
    request: NativeFileDialogRequest,
) -> Result<Picked, String> {
    let (sender, receiver) = oneshot::channel();
    app.run_on_main_thread(move || show(parent.as_ref(), request, sender))
        .map_err(|error| error.to_string())?;
    receiver
        .await
        .map_err(|_| "dialog went away without a response".to_owned())
}

/// 主线程上：建框、设父窗口与选项、挂回应，然后显示（不阻塞主循环）。
fn show<R: Runtime>(
    parent: Option<&Window<R>>,
    request: NativeFileDialogRequest,
    sender: oneshot::Sender<Picked>,
) {
    let parent = parent.and_then(|window| match window.gtk_window() {
        Ok(gtk_window) => Some(gtk_window),
        Err(error) => {
            tracing::warn!(label = window.label(), %error, "file dialog parent unavailable");
            None
        }
    });
    let kind = request.kind;
    let dialog = FileChooserNative::new(
        request.title.as_deref(),
        parent.as_ref(),
        action(kind),
        None,
        None,
    );
    dialog.set_modal(true);
    dialog.set_select_multiple(kind.multiple());
    if kind.save() {
        dialog.set_do_overwrite_confirmation(true);
    }
    let location = initial_location(request.default_path.as_deref(), kind.save(), Path::is_dir);
    if let Some(location) = location {
        if let Some(folder) = &location.folder {
            let _ = dialog.set_current_folder(folder);
        }
        if let Some(name) = &location.name {
            dialog.set_current_name(name);
        }
    }
    for filter in &request.filters {
        let patterns = extension_patterns(&filter.extensions);
        if patterns.is_empty() {
            continue;
        }
        let gtk_filter = FileFilter::new();
        gtk_filter.set_name(Some(filter.name.as_str()));
        for pattern in &patterns {
            gtk_filter.add_pattern(pattern);
        }
        dialog.add_filter(gtk_filter);
    }

    // 回应前 GTK 不替我们留着框：自己持一份，回应后放掉（同时断开闭包 → 框的引用环）。
    // 放掉挑到下一轮空闲再做，不在回应信号还在派发时放掉最后一个引用。
    let keep_alive: Rc<RefCell<Option<FileChooserNative>>> =
        Rc::new(RefCell::new(Some(dialog.clone())));
    let sender = RefCell::new(Some(sender));
    dialog.connect_response(move |dialog, response| {
        let picked = (response == ResponseType::Accept)
            .then(|| dialog.filenames())
            .filter(|paths| !paths.is_empty());
        if let Some(sender) = sender.borrow_mut().take() {
            let _ = sender.send(picked);
        }
        dialog.destroy();
        let held = keep_alive.borrow_mut().take();
        let _ = glib::idle_add_local_once(move || drop(held));
    });
    dialog.show();
}

fn action(kind: NativeFileDialogKind) -> FileChooserAction {
    if kind.save() {
        FileChooserAction::Save
    } else if kind.directory() {
        FileChooserAction::SelectFolder
    } else {
        FileChooserAction::Open
    }
}
