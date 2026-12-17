//! 手机一轮的附件与正文（bridgeSend.ts `attachFiles`、bridgeQueue.ts `buildTurn`）：
//! 文件拷进对话附件目录、标记就位、点名的技能，以及记下附件大小供预览回显。
use serde_json::{json, Value};

use super::super::view::message_parts::file_markers_of;
use super::ack::{self, code, Fail};
use super::compose::{self, Parsed};
use super::{capability, Core};
use crate::commands::file_manager::chat_attachment::copy_local_into;
use crate::tui_bridge::host_api::TurnInput;

/// 附件大小记多少条（messageAttachments.ts `KNOWN_SIZES_LIMIT`）。
const KNOWN_SIZES_LIMIT: usize = 500;
/// 算作图片的 MIME 前缀（bridgeSend.ts `keptFiles`）。
const IMAGE_MIME_PREFIX: &str = "image/";

pub(super) struct Built {
    pub(super) turn: TurnInput,
    pub(super) sizes: Vec<(String, u64)>,
}

/// 落好的附件：标记（按手机传来的顺序）、`file_id` → 标记、图片附件与要记下的大小。
#[derive(Default)]
struct Attached {
    markers: Vec<String>,
    by_id: Vec<(String, String)>,
    images: Vec<Value>,
    sizes: Vec<(String, u64)>,
}

/// bridgeSend.ts `attachFiles`：手机传来的文件拷进对话附件目录（与桌面拖入同一个落盘主体）。
async fn attach(thread_id: &str, raw: Option<&Value>) -> Result<Attached, String> {
    let files = raw.and_then(Value::as_array).into_iter().flatten();
    let state = crate::host::app_state();
    let mut out = Attached::default();
    for file in files.filter(|file| file.get("path").is_some_and(Value::is_string)) {
        let path = ack::str_of(file, "path").to_owned();
        let name = ack::str_of(file, "name").to_owned();
        let dir = state.conversations_dir();
        let (owned_name, owned_thread) = (name.clone(), thread_id.to_owned());
        let _scope = state.account_scope_write_lock.read().await;
        let record = crate::runtime::spawn_blocking(move || {
            copy_local_into(&dir, path, owned_name, owned_thread)
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.code)?;
        let marker = compose::file_marker(&record.id, &name, &record.stored_path);
        out.markers.push(marker.clone());
        out.by_id
            .push((ack::str_of(file, "file_id").to_owned(), marker));
        let size = file.get("size").and_then(Value::as_f64).unwrap_or(0.0);
        out.sizes
            .push((record.stored_path.clone(), size.max(0.0) as u64));
        if record.is_image {
            out.images.push(json!({
                "path": record.stored_path, "name": name,
                "mime_type": compose::image_media_type(&name),
            }));
        }
    }
    Ok(out)
}

/// 编辑重发时原消息里的附件（bridgeSend.ts `keptFiles`）：按标记 id 或下标都能引用，只在正文里
/// 引用了才保留；图片照旧作为模型图片附件带上。
#[derive(Debug, Default, Clone, PartialEq)]
pub(super) struct Kept {
    pub(super) by_id: Vec<(String, String)>,
    pub(super) images: Vec<Value>,
}

/// 原消息的正文 → [`Kept`]（mime 按 `mimeOf`，是 `image/` 的算图片）。
pub(super) fn kept_files(content: &str) -> Kept {
    let mut kept = Kept::default();
    for (index, file) in file_markers_of(content).into_iter().enumerate() {
        kept.by_id.push((file.id.clone(), file.marker.clone()));
        kept.by_id.push((index.to_string(), file.marker));
        if file.mime.starts_with(IMAGE_MIME_PREFIX) {
            kept.images.push(json!({
                "path": file.path, "name": file.name, "mime_type": file.mime,
            }));
        }
    }
    kept
}

/// bridgeQueue.ts `buildTurn`：附件落盘、标记就位、点名的技能；落盘失败回 `internal`。
pub(super) async fn build(thread_id: &str, body: &Value, parsed: &Parsed) -> Result<Built, Fail> {
    build_keeping(thread_id, body, parsed, Kept::default()).await
}

/// 同 [`build`]，另带上编辑时保留的原附件（bridgeSend.ts `handleEdit`）：新附件与原附件同 id 时用新的；
/// 原图片只在拼好的正文还引用着时带上，排在新图片前。
pub(super) async fn build_keeping(
    thread_id: &str,
    body: &Value,
    parsed: &Parsed,
    kept: Kept,
) -> Result<Built, Fail> {
    let attached = if parsed.has_files {
        attach(thread_id, body.get("attachments"))
            .await
            .map_err(|error| {
                tracing::warn!(%error, "mobile attach files failed");
                Fail::new(code::INTERNAL, "could not attach the files")
            })?
    } else {
        Attached::default()
    };
    let quote = std::iter::once(parsed.quote.clone());
    let leading: Vec<String> = quote.chain(attached.markers).collect();
    let known: Vec<(String, String)> = attached.by_id.into_iter().chain(kept.by_id).collect();
    let text = compose::place_files(&parsed.text, &known, &leading);
    let sent: Vec<String> = file_markers_of(&text)
        .into_iter()
        .map(|file| file.path)
        .collect();
    let images: Vec<Value> = kept
        .images
        .into_iter()
        .filter(|image| sent.iter().any(|path| path == ack::str_of(image, "path")))
        .chain(attached.images)
        .collect();
    let named = compose::named_skills(&parsed.text, body.get("skills"));
    let skills = if named.is_empty() {
        named
    } else {
        let known = capability::enabled_skills().await;
        named
            .into_iter()
            .filter(|name| known.contains(name))
            .collect()
    };
    let turn = TurnInput {
        thread_id: thread_id.to_owned(),
        text,
        explicit_skills: skills,
        image_attachments: images,
        ..TurnInput::default()
    };
    Ok(Built {
        turn,
        sizes: attached.sizes,
    })
}

/// 记下附件大小，超过上限丢最早的键。
pub(super) fn remember_sizes(core: &mut Core, sizes: Vec<(String, u64)>) {
    for (path, size) in sizes {
        core.sizes.insert(path, size);
    }
    while core.sizes.len() > KNOWN_SIZES_LIMIT {
        let Some(key) = core.sizes.keys().next().cloned() else {
            break;
        };
        core.sizes.remove(&key);
    }
}
