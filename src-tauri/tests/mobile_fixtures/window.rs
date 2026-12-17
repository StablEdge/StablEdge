//! 图形版宿主投影跑道（齐5）：`gui_input_*.json` 用 `base` 引用一份共用夹具，把它的步骤按图形版
//! 窗口的送法喂给 `view::window_state::WindowProjection`——整份输入带递增 seq 送、手机动作随输入、
//! 合并推送靠 tick——与原夹具同一份期望帧逐帧比对；`extra_steps` 是只在这里跑的补充步骤，`after`
//! 是插在 base 第几步之后。门控只在 mobile_fixtures.rs 的 `mod window` 一处。
//!
//! 步骤映射：
//! - connect：换在线名单后送一份输入（名单变了宿主当场投影）；cursor 归一同共用跑道；
//! - project：在 `at - FLUSH_EVERY_MS` 送输入，再在 `at` tick（合并推送正好在 at，同 TS 的 500ms 防抖）；
//! - sync / open / close / watch / mark_declined / mark_resolved：对应的 `BridgeAction`，随一份输入送；
//!   没写 `input` 的沿用上一份；
//! - replay：拿当前 seq 加 `seq_delta` 重送，必须被整份丢掉；tick：只 tick；
//! - `needs_changed`（写了才比）：上次比过之后推给手机的待处理项变没变；`next_wake`：下次唤醒时刻。
//!   `reschedule` / `next_deadline` 由共用跑道比，这里不比。

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::expand::expand;
use super::view::window_state::{BridgeAction, WindowProjection, FLUSH_EVERY_MS};
use super::view::{BridgeInput, Frame, Outgoing};
use super::{is_gui_input, pretty, strings, text, CURSOR, FIXTURE_DIR, SNAPSHOT};

struct WindowRunner {
    name: String,
    inputs: Map<String, Value>,
    window: WindowProjection,
    online: Vec<String>,
    input: BridgeInput,
    at: i64,
    seq: u64,
    offset: u64,
}

impl WindowRunner {
    /// 步骤写了 `at` / `input` 就换上，没写沿用上一步的。
    fn load(&mut self, step: &Value) {
        if let Some(at) = step.get("at").and_then(Value::as_i64) {
            self.at = at;
        }
        let key = text(step, "input");
        if key.is_empty() {
            return;
        }
        let raw = self.inputs.get(key);
        let raw = raw.unwrap_or_else(|| panic!("{}: unknown input {key}", self.name));
        self.input = serde_json::from_value(raw.clone())
            .unwrap_or_else(|err| panic!("{}: input {key}: {err}", self.name));
    }

    fn send(&mut self, actions: Vec<BridgeAction>, now: i64) -> Vec<Outgoing> {
        self.seq += 1;
        assert!(
            self.window.accept(self.seq),
            "{}: seq {} refused",
            self.name,
            self.seq
        );
        let (input, online) = (self.input.clone(), self.online.clone());
        self.window.apply(input, online, actions, now)
    }

    fn connect(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        self.online = strings(step, "devices");
        let out = self.send(Vec::new(), self.at);
        let first = out.iter().position(|o| o.frame.kind == SNAPSHOT);
        let first = first.unwrap_or_else(|| panic!("{}: step {index} no snapshot", self.name));
        let cursor = out[first].frame.body.get(CURSOR).and_then(Value::as_u64);
        self.offset = cursor.unwrap_or_default().saturating_sub(1);
        out.into_iter().skip(first).collect()
    }

    fn project(&mut self) -> Vec<Outgoing> {
        let mut out = self.send(Vec::new(), self.at - FLUSH_EVERY_MS);
        out.extend(self.window.tick(self.at));
        out
    }

    fn replay(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        let delta = step
            .get("seq_delta")
            .and_then(Value::as_i64)
            .unwrap_or_default();
        let seq = self.seq.checked_add_signed(delta).unwrap_or_default();
        let label = format!("{}: step {index} replayed seq {seq}", self.name);
        assert!(!self.window.accept(seq), "{label} accepted");
        Vec::new()
    }

    fn action(&self, index: usize, step: &Value) -> BridgeAction {
        let device_id = text(step, "device").to_owned();
        let conversation_id = text(step, "conversation_id").to_owned();
        let need_id = text(step, "need_id").to_owned();
        match text(step, "op") {
            "sync" => BridgeAction::Snapshot { device_id },
            "open" => BridgeAction::Open {
                device_id,
                conversation_id,
            },
            "close" => BridgeAction::Close {
                device_id,
                conversation_id,
            },
            "watch" => BridgeAction::Watch { conversation_id },
            "mark_declined" => BridgeAction::DeclinedByPhone { need_id },
            "mark_resolved" => BridgeAction::ResolvedByPhone { need_id },
            other => panic!(
                "{}: step {index} op {other} has no window mapping",
                self.name
            ),
        }
    }

    fn run(&mut self, index: usize, step: &Value) -> Vec<Outgoing> {
        let op = text(step, "op");
        if op == "replay" {
            return self.replay(index, step);
        }
        self.load(step);
        match op {
            "connect" => self.connect(index, step),
            "project" => self.project(),
            "tick" => self.window.tick(self.at),
            _ => {
                let action = self.action(index, step);
                self.send(vec![action], self.at)
            }
        }
    }

    /// 写了才比：待处理项变没变、下次唤醒时刻。
    fn check_after(&mut self, index: usize, step: &Value) {
        let changed = step.get("needs_changed").and_then(Value::as_bool);
        if let Some(expected) = changed {
            let actual = self.window.take_needs_changed().is_some();
            assert_eq!(
                actual, expected,
                "{}: step {index} needs_changed",
                self.name
            );
        }
        if let Some(expected) = step.get("next_wake") {
            let actual = self.window.next_wake_ms(self.at);
            assert_eq!(
                actual,
                expected.as_i64(),
                "{}: step {index} next_wake",
                self.name
            );
        }
    }

    /// `{device, type, body}`，cursor 归一到第一份快照为 1（同共用跑道）。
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

fn read_json(path: &Path) -> Value {
    let shown = path.display();
    let raw = fs::read_to_string(path).unwrap_or_else(|err| panic!("{shown}: {err}"));
    serde_json::from_str(&raw).unwrap_or_else(|err| panic!("{shown}: {err}"))
}

/// base 的步骤，按 `after` 插进补充步骤。
fn merged_steps(base: &[Value], extra: &[Value]) -> Vec<Value> {
    let mut steps = Vec::new();
    for (index, step) in base.iter().enumerate() {
        steps.push(step.clone());
        let after = |e: &&Value| e.get("after").and_then(Value::as_u64) == Some(index as u64);
        steps.extend(extra.iter().filter(after).cloned());
    }
    steps
}

fn run_gui_fixture(dir: &Path, path: &Path) {
    let doc = read_json(path);
    let base = read_json(&dir.join(text(&doc, "base")));
    let defs = base.get("defs").and_then(Value::as_object);
    let defs = defs.cloned().unwrap_or_default();
    let inputs = expand(base.get("inputs").unwrap_or(&Value::Null), &defs);
    let base_steps = expand(base.get("steps").unwrap_or(&Value::Null), &defs);
    let extra = doc.get("extra_steps").and_then(Value::as_array);
    let base_steps = base_steps.as_array().cloned().unwrap_or_default();
    let steps = merged_steps(&base_steps, extra.map(Vec::as_slice).unwrap_or_default());
    let mut runner = WindowRunner {
        name: text(&doc, "name").to_owned(),
        inputs: inputs.as_object().cloned().unwrap_or_default(),
        window: WindowProjection::default(),
        online: Vec::new(),
        input: BridgeInput::default(),
        at: 0,
        seq: 0,
        offset: 0,
    };
    for (index, step) in steps.iter().enumerate() {
        let out = runner.run(index, step);
        runner.check_after(index, step);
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
fn gui_input_fixtures_match_window_projection() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(FIXTURE_DIR);
    let entries = fs::read_dir(&dir).unwrap_or_else(|err| panic!("{}: {err}", dir.display()));
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| is_gui_input(path))
        .collect();
    paths.sort();
    assert!(
        !paths.is_empty(),
        "no gui_input fixtures in {}",
        dir.display()
    );
    for path in paths {
        run_gui_fixture(&dir, &path);
    }
}
