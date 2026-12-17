//! 手机业务帧投影的共用夹具（tests/fixtures/mobile/*.json）：逐步喂给 Rust 投影，与期望帧逐帧比对。
//! 同一批夹具由 src/features/mobile-companion/fixtures.parity.test.ts 喂给 TS 桥，两边口径一致。
//!
//! 夹具格式：`defs` 放可复用片段（宏见 expand.rs），`inputs` 是具名的 [`BridgeInput`]（`now` /
//! `online` / `viewing` 由步骤注入），`steps` 逐步执行并比对 `expect`。`rust_only` 的步骤 TS 侧跳过。
//! 连上时第一份快照之前的帧（TS 基线为空时的补推、首次 `projects.changed`）两边都丢弃，cursor 按
//! 第一份快照记为 1 归一。
//! `inputs` 里的 `locale` / `workspace_root` 是宿主语言与项目根，
//! `decision_items` 是宿主待答表原样；夹具里的 `notes` 记两边收敛不了的差异（不参与比对）。
//! `gui_input_*.json` 引用一份共用夹具、按图形版窗口的送法跑（齐5，见 mobile_fixtures/window.rs），这里不跑。

#[path = "../src/mobile/business/view/mod.rs"]
mod view;

// 测试入口是 crate 根，`mod x;` 默认找 tests/x.rs；夹具辅助模块放在同名目录下，要写明路径。
#[path = "mobile_fixtures/expand.rs"]
mod expand;
#[path = "mobile_fixtures/hints.rs"]
mod hints;
#[path = "mobile_fixtures/phone_hints.rs"]
mod phone_hints;
#[path = "mobile_fixtures/texts.rs"]
mod texts;
// 只服务于图形版窗口的投影，纯终端由 headless 投影负责。
#[cfg(feature = "gui")]
#[path = "mobile_fixtures/window.rs"]
mod window;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use expand::expand;
use view::{BridgeInput, BridgeState, Frame, Outgoing};

const FIXTURE_DIR: &str = "tests/fixtures/mobile";
const SNAPSHOT: &str = "snapshot";
const CURSOR: &str = "cursor";
/// 图形版窗口跑道的夹具前缀：只有 `window` 跑，共用跑道跳过。
const GUI_INPUT_PREFIX: &str = "gui_input_";

/// 文件名是不是图形版窗口跑道的夹具。
fn is_gui_input(path: &Path) -> bool {
    let name = path.file_name().and_then(|name| name.to_str());
    name.is_some_and(|name| name.starts_with(GUI_INPUT_PREFIX))
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn strings(value: &Value, key: &str) -> Vec<String> {
    let items = value
        .get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten();
    items.filter_map(Value::as_str).map(str::to_owned).collect()
}

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

struct Runner {
    name: String,
    inputs: Map<String, Value>,
    state: BridgeState,
    online: Vec<String>,
    viewing: HashMap<String, String>,
    offset: u64,
}

impl Runner {
    fn input(&self, step: &Value) -> BridgeInput {
        let key = text(step, "input");
        let raw = self.inputs.get(key);
        let raw = raw.unwrap_or_else(|| panic!("{}: unknown input {key}", self.name));
        let mut input: BridgeInput = serde_json::from_value(raw.clone())
            .unwrap_or_else(|err| panic!("{}: input {key}: {err}", self.name));
        input.now = step.get("at").and_then(Value::as_i64).unwrap_or_default();
        input.online = self.online.clone();
        input.viewing = self.viewing.clone();
        input
    }

    /// 投影之后：限流重刷与限时卡截止时间（步骤里写了才比）。
    fn check_after(&mut self, index: usize, step: &Value, input: &BridgeInput) {
        let reschedule = view::take_reschedule(&mut self.state);
        if let Some(expected) = step.get("reschedule").and_then(Value::as_bool) {
            let label = format!("{}: step {index} reschedule", self.name);
            assert_eq!(reschedule, expected, "{label}");
        }
        if let Some(expected) = step.get("next_deadline") {
            let actual = view::next_deadline(&self.state, input.now);
            let label = format!("{}: step {index} next_deadline", self.name);
            assert_eq!(actual, expected.as_f64(), "{label}");
        }
    }

    fn project(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        let input = self.input(step);
        let out = view::project(&mut self.state, &input);
        self.check_after(index, step, &input);
        out
    }

    fn connect(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        self.online = strings(step, "devices");
        let out = self.project(index, step);
        let first = out.iter().position(|o| o.frame.kind == SNAPSHOT);
        let first = first.unwrap_or_else(|| panic!("{}: connect without snapshot", self.name));
        let cursor = out[first].frame.body.get(CURSOR).and_then(Value::as_u64);
        self.offset = cursor.unwrap_or_default().saturating_sub(1);
        out.into_iter().skip(first).collect()
    }

    fn sync(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        let input = self.input(step);
        let mut out = view::project(&mut self.state, &input);
        let frame = view::snapshot(&mut self.state, &input);
        let device = Some(text(step, "device").to_owned());
        out.push(Outgoing { device, frame });
        self.check_after(index, step, &input);
        out
    }

    fn open(&mut self, step: &Value) -> Vec<Outgoing> {
        let device = text(step, "device").to_owned();
        let conversation = text(step, "conversation_id");
        self.viewing.insert(device.clone(), conversation.to_owned());
        let input = self.input(step);
        let frame = view::conversation_messages(&mut self.state, &input, conversation);
        let to = |frame| Outgoing {
            device: Some(device.clone()),
            frame,
        };
        frame.map(to).into_iter().collect()
    }

    fn close(&mut self, step: &Value) {
        let device = text(step, "device");
        let conversation = text(step, "conversation_id");
        let viewed = self.viewing.get(device);
        if viewed.is_some_and(|id| id == conversation) {
            self.viewing.remove(device);
        }
    }

    fn thinking(&self, index: usize, step: &Value) {
        let input = self.input(step);
        let conversation = text(step, "conversation_id");
        let thread = input.threads.iter().find(|t| t.meta.id == conversation);
        let found = thread.and_then(|t| view::thinking_text(t, text(step, "message_id")));
        let shape =
            |(body, truncated): (String, bool)| json!({ "text": body, "truncated": truncated });
        let actual = found.map_or(Value::Null, shape);
        let expected = step.get("expect_thinking").cloned().unwrap_or(Value::Null);
        assert_eq!(actual, expected, "{}: step {index} thinking", self.name);
    }

    fn run(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        let need = text(step, "need_id");
        match text(step, "op") {
            "connect" => self.connect(index, step),
            "project" => self.project(index, step),
            "sync" => self.sync(index, step),
            "open" => self.open(step),
            "append_tick" => {
                let input = self.input(step);
                view::append_tick(&mut self.state, &input)
            }
            "close" => {
                self.close(step);
                Vec::new()
            }
            "thinking" => {
                self.thinking(index, step);
                Vec::new()
            }
            "watch" => {
                view::watch(&mut self.state, text(step, "conversation_id"));
                Vec::new()
            }
            "mark_declined" => {
                view::mark_declined_by_phone(&mut self.state, need);
                Vec::new()
            }
            "mark_resolved" => {
                view::mark_resolved_by_phone(&mut self.state, need);
                Vec::new()
            }
            other => panic!("{}: step {index} unknown op {other}", self.name),
        }
    }

    /// `{device, type, body}`，cursor 归一到第一份快照为 1。
    fn frame_json(&self, out: &Outgoing) -> Value {
        let Frame { kind, body } = &out.frame;
        let mut body = body.clone();
        if let Some(cursor) = body.get_mut(CURSOR) {
            let raw = cursor.as_u64().unwrap_or_default();
            *cursor = Value::from(raw.saturating_sub(self.offset));
        }
        json!({ "device": out.device, "type": kind, "body": body })
    }
}

fn run_fixture(path: &Path) {
    let shown = path.display();
    let raw = fs::read_to_string(path).unwrap_or_else(|err| panic!("{shown}: {err}"));
    let doc: Value = serde_json::from_str(&raw).unwrap_or_else(|err| panic!("{shown}: {err}"));
    let defs = doc.get("defs").and_then(Value::as_object);
    let defs = defs.cloned().unwrap_or_default();
    let inputs = expand(doc.get("inputs").unwrap_or(&Value::Null), &defs);
    let steps = expand(doc.get("steps").unwrap_or(&Value::Null), &defs);
    let mut runner = Runner {
        name: text(&doc, "name").to_owned(),
        inputs: inputs.as_object().cloned().unwrap_or_default(),
        state: BridgeState::default(),
        online: Vec::new(),
        viewing: HashMap::new(),
        offset: 0,
    };
    for (index, step) in steps.as_array().into_iter().flatten().enumerate() {
        let out = runner.run(index, step);
        let actual = Value::Array(out.iter().map(|o| runner.frame_json(o)).collect());
        let expected = step.get("expect").cloned().unwrap_or_else(|| json!([]));
        assert!(
            actual == expected,
            "{}: step {index} ({}) frames differ\nexpected: {}\nactual: {}",
            runner.name,
            text(step, "op"),
            pretty(&expected),
            pretty(&actual)
        );
    }
}

#[test]
fn shared_fixtures_match_rust_projection() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(FIXTURE_DIR);
    let entries = fs::read_dir(&dir).unwrap_or_else(|err| panic!("{}: {err}", dir.display()));
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .filter(|path| !is_gui_input(path))
        .collect();
    paths.sort();
    assert!(!paths.is_empty(), "no fixtures in {}", dir.display());
    for path in paths {
        run_fixture(&path);
    }
}
