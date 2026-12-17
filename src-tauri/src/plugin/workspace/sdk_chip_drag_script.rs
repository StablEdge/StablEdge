//! 注入 SDK 的拖拽片段：只产出一个函数 `startChipDrag(pointerEvent, options)`，挂在
//! `stabledgePlugin.chat` 下（命名空间对象 `chatApi` 由 `sdk_chat_script.rs` 组装，并把本片段接在它前面，
//! 这里不建 chat 对象）。它把插件里按下的指针变成一次「拖包裹进主窗口输入框」的宿主拖拽会话
//! （桥方法 `chat.chip_drag`）。
//!
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行；依赖其中的 `request`、`userActivated` 与
//! `INVALID_REQUEST_CODE`。指针还在 iframe 里时由这里转发 move / end / Esc；指针一出 iframe，
//! 浏览器就把指针事件直接送给主窗口（实测 pointer capture 跨不出跨站 iframe），由宿主会话自己接手。
//! 所以 start 的回包要等整个拖拽结束才给，以它为准收尾。
//!
//! JS 主体是不经 `format!` 的原样字符串；[`render`] 把常量与主体包进一个立即执行函数，
//! 只向外暴露 `startChipDrag` 一个名字，免得和同作用域里别的 SDK 片段撞名。

use crate::plugin::generated_workspace_protocol::methods;

/// move 至少隔这么久才发一条：宿主对每个界面限速 60 次/秒，20 次/秒给插件自己的请求留足余量。
const CHIP_DRAG_MOVE_MIN_INTERVAL_MS: u64 = 50;
/// 与前端 `PLUGIN_CHIP_DRAG_PHASE`、schema 的 `phase` 枚举一致。
const PHASE_START: &str = "start";
const PHASE_MOVE: &str = "move";
const PHASE_END: &str = "end";
const PHASE_CANCEL: &str = "cancel";
/// 焦点在 iframe 里时 Esc 只送到 iframe（实测主窗口收不到），由这里转成 cancel。
const CANCEL_KEY: &str = "Escape";

const CHIP_DRAG_SCRIPT: &str = r#"let activeChipDrag = null;
function chipDragFailure(message) {
  return Object.assign(new Error(message), { code: INVALID_REQUEST_CODE, retryable: false });
}
function chipDragFields(options) {
  const fields = {};
  for (const name of ["chip", "label", "ref", "text", "files"]) {
    if (options[name] !== undefined) fields[name] = options[name];
  }
  return fields;
}
function startChipDrag(pointerEvent, options) {
  if (!pointerEvent || typeof pointerEvent.pointerId !== "number") {
    return Promise.reject(chipDragFailure("startChipDrag needs the pointerdown event"));
  }
  if (!options || typeof options.chip !== "string" || options.chip.length === 0) {
    return Promise.reject(chipDragFailure("startChipDrag needs options.chip"));
  }
  if (activeChipDrag) activeChipDrag.abort();
  const dragId = crypto.randomUUID();
  const pointerId = pointerEvent.pointerId;
  const target = pointerEvent.target;
  let captured = false;
  try {
    if (target && typeof target.setPointerCapture === "function") {
      target.setPointerCapture(pointerId);
      captured = true;
    }
  } catch (error) {
    captured = false;
  }
  let finished = false;
  let lastMoveAt = 0;
  let moveTimer = 0;
  let queuedPoint = null;
  const send = (phase, extra) =>
    request(CHIP_DRAG_METHOD, Object.assign({ phase, drag_id: dragId }, extra)).catch(() => {});
  const flushMove = () => {
    moveTimer = 0;
    if (finished || !queuedPoint) return;
    lastMoveAt = Date.now();
    const point = queuedPoint;
    queuedPoint = null;
    send(CHIP_DRAG_PHASE_MOVE, point);
  };
  const onMove = (event) => {
    if (event.pointerId !== pointerId) return;
    queuedPoint = { x: event.clientX, y: event.clientY };
    if (moveTimer) return;
    const wait = Math.max(0, lastMoveAt + CHIP_DRAG_MOVE_MIN_INTERVAL_MS - Date.now());
    moveTimer = setTimeout(flushMove, wait);
  };
  const finish = () => {
    if (finished) return false;
    finished = true;
    if (moveTimer) clearTimeout(moveTimer);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("keydown", onKey, true);
    if (captured) {
      try { target.releasePointerCapture(pointerId); } catch (error) { captured = false; }
    }
    if (activeChipDrag && activeChipDrag.dragId === dragId) activeChipDrag = null;
    return true;
  };
  const cancel = () => {
    if (finish()) send(CHIP_DRAG_PHASE_CANCEL, {});
  };
  function onUp(event) {
    if (event.pointerId !== pointerId) return;
    if (finish()) send(CHIP_DRAG_PHASE_END, { x: event.clientX, y: event.clientY });
  }
  function onCancel(event) {
    if (event.pointerId === pointerId) cancel();
  }
  function onKey(event) {
    if (event.key !== CHIP_DRAG_CANCEL_KEY) return;
    event.preventDefault();
    cancel();
  }
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("keydown", onKey, true);
  activeChipDrag = { dragId, abort: cancel };
  return request(CHIP_DRAG_METHOD, Object.assign(
    { phase: CHIP_DRAG_PHASE_START, drag_id: dragId },
    chipDragFields(options),
    { x: pointerEvent.clientX, y: pointerEvent.clientY, user_activated: userActivated() }
  )).then((result) => {
    finish();
    return { inserted: Boolean(result && result.inserted === true) };
  }, (error) => {
    finish();
    throw error;
  });
}"#;

/// 渲染拖拽片段：立即执行函数里先以 `const` 注入方法名、阶段名、节流间隔与取消键，再接原样
/// JS 主体，最后只把 `startChipDrag` 交出来。
pub(super) fn render() -> String {
    format!(
        "const startChipDrag = (() => {{\n\
         const CHIP_DRAG_METHOD = {method};\n\
         const CHIP_DRAG_PHASE_START = {start};\n\
         const CHIP_DRAG_PHASE_MOVE = {move_phase};\n\
         const CHIP_DRAG_PHASE_END = {end};\n\
         const CHIP_DRAG_PHASE_CANCEL = {cancel};\n\
         const CHIP_DRAG_MOVE_MIN_INTERVAL_MS = {CHIP_DRAG_MOVE_MIN_INTERVAL_MS};\n\
         const CHIP_DRAG_CANCEL_KEY = {cancel_key};\n\
         {CHIP_DRAG_SCRIPT}\n\
         return startChipDrag;\n\
         }})();",
        method = js_string(methods::CHAT_CHIP_DRAG),
        start = js_string(PHASE_START),
        move_phase = js_string(PHASE_MOVE),
        end = js_string(PHASE_END),
        cancel = js_string(PHASE_CANCEL),
        cancel_key = js_string(CANCEL_KEY),
    )
}

fn js_string(value: &str) -> String {
    serde_json::Value::from(value).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chip_drag_script_injects_method_phases_and_interval() {
        let source = render();
        assert!(source.contains(&format!(
            r#"const CHIP_DRAG_METHOD = "{}";"#,
            methods::CHAT_CHIP_DRAG
        )));
        for line in [
            r#"const CHIP_DRAG_PHASE_START = "start";"#,
            r#"const CHIP_DRAG_PHASE_MOVE = "move";"#,
            r#"const CHIP_DRAG_PHASE_END = "end";"#,
            r#"const CHIP_DRAG_PHASE_CANCEL = "cancel";"#,
            "const CHIP_DRAG_MOVE_MIN_INTERVAL_MS = 50;",
            r#"const CHIP_DRAG_CANCEL_KEY = "Escape";"#,
        ] {
            assert!(source.contains(line), "missing `{line}`");
        }
        assert!(source.contains(CHIP_DRAG_SCRIPT));
    }

    #[test]
    fn chip_drag_script_exposes_only_start_chip_drag() {
        let source = render();
        assert!(source.starts_with("const startChipDrag = (() => {"));
        assert!(source.ends_with("return startChipDrag;\n})();"));
        assert!(source.contains("user_activated: userActivated()"));
        assert!(!source.contains("chatApi"));
    }

    #[test]
    fn sdk_script_mounts_start_chip_drag_under_chat() {
        let source = super::super::sdk_script::render(&serde_json::json!({
            "protocolVersion": "1.0",
            "instanceId": "test",
            "nonce": "test",
            "surfaceKind": "workspace"
        }));
        assert!(source.contains("chat: chatApi"));
        assert!(source.contains("  startChipDrag\n});"));
        assert!(!source.contains("chat: Object.freeze({ startChipDrag })"));
        assert_eq!(source.matches("const startChipDrag = (() => {").count(), 1);
        assert!(!source.contains("{chip_drag_script}"));
    }
}
