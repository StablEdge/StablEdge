//! 专注浮层的数据与状态机（草案「客户端交互」）：终端勾选、屏幕 / 窗口小窗、已选的混合列表、
//! 工作要求。只管数据；按键在 `app::focus_keys`，画在 `ui::focus`。

use serde_json::{json, Map, Value};

use crate::editor::Editor;
use crate::protocol::focus::{
    FocusCaps, FocusStatus, PickedTarget, TerminalItem, KEY_TERMINAL, KIND_TERMINAL,
    REQUIREMENT_MAX,
};

/// 已选的一项：终端或屏幕 / 窗口。
#[derive(Clone, Debug, PartialEq)]
pub enum Entry {
    Terminal {
        shell_id: String,
        label: String,
    },
    Visual {
        target: PickedTarget,
        regions: Option<Value>,
    },
}

impl Entry {
    /// 与宿主 watch 的 `key` 同一套写法。
    pub fn key(&self) -> String {
        match self {
            Self::Terminal { shell_id, .. } => format!("{KEY_TERMINAL}{shell_id}"),
            Self::Visual { target, .. } => target.key.clone(),
        }
    }

    pub fn label(&self) -> &str {
        match self {
            Self::Terminal { label, .. } => label,
            Self::Visual { target, .. } => &target.label,
        }
    }

    /// `terminal` / `display` / `window`。
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Terminal { .. } => KIND_TERMINAL,
            Self::Visual { target, .. } => target.kind(),
        }
    }

    pub fn is_terminal(&self) -> bool {
        matches!(self, Self::Terminal { .. })
    }

    /// `focus.start` / `focus.add` 的 `targets` 里的一项。
    pub fn spec(&self) -> Value {
        match self {
            Self::Terminal { shell_id, .. } => json!({"kind": KIND_TERMINAL, "shell_id": shell_id}),
            Self::Visual { target, regions } => {
                let mut v =
                    json!({"kind": target.kind(), "target": target.target, "label": target.label});
                if let Some(regions) = regions {
                    v["regions"] = regions.clone();
                }
                v
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Select,
    Requirement,
}

/// 新开专注，还是专注中追加（`/focus add`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PanelMode {
    Start,
    Add,
}

/// 浮层里能停光标的一行。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Row {
    Terminal(usize),
    Pick,
    Chosen(usize),
}

/// 浮层里的一行提示（画的时候再取文案，切语言立即生效）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// 终端已到上限，拒绝再勾。
    TerminalLimit,
    /// 小窗回来的屏幕 / 窗口超过上限，丢掉了几个。
    VisualTrimmed(usize),
    /// 已经在盯（追加时）。
    AlreadyWatched,
    /// 一个都没选就按了确认。
    NeedTargets,
    /// 工作要求到字数上限了。
    TooLong,
}

/// 按键交给调用方做的事。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    None,
    /// 调 `focus.pick`。
    Pick,
    /// 选好了：新开时已进入工作要求，追加时直接 `focus.add`。
    Confirmed,
}

pub struct Panel {
    pub mode: PanelMode,
    pub stage: Stage,
    pub terminals: Vec<TerminalItem>,
    /// 拉终端列表失败时的说明（已渲染好的错误）。
    pub terminals_error: Option<String>,
    pub chosen: Vec<Entry>,
    pub cursor: usize,
    /// 能不能选屏幕 / 窗口（`caps.visual`）。
    pub visual: bool,
    /// 不能选时的原因（`no_display` 等）。
    pub visual_reason: Option<String>,
    pub max_terminals: usize,
    pub max_targets: usize,
    /// 追加时已经在盯的 key、终端数、屏幕窗口数。
    pub watched: Vec<String>,
    pub watched_terminals: usize,
    pub watched_visual: usize,
    /// 正在本地等小窗回包（Esc 放弃）。
    pub picking: bool,
    pub requirement: Editor,
    pub notice: Option<Notice>,
}

impl Panel {
    pub fn new(mode: PanelMode, caps: &FocusCaps, status: Option<&FocusStatus>) -> Self {
        let watches = status.map(|s| s.watches.as_slice()).unwrap_or_default();
        Self {
            mode,
            stage: Stage::Select,
            terminals: Vec::new(),
            terminals_error: None,
            chosen: Vec::new(),
            cursor: 0,
            visual: caps.visual,
            visual_reason: caps.visual_reason().map(str::to_owned),
            max_terminals: caps.max_terminals,
            max_targets: caps.max_targets,
            watched: watches.iter().map(|w| w.key.clone()).collect(),
            watched_terminals: watches.iter().filter(|w| !w.is_visual()).count(),
            watched_visual: watches.iter().filter(|w| w.is_visual()).count(),
            picking: false,
            requirement: Editor::default(),
            notice: None,
        }
    }

    pub fn rows(&self) -> Vec<Row> {
        let mut rows: Vec<Row> = (0..self.terminals.len()).map(Row::Terminal).collect();
        if self.visual {
            rows.push(Row::Pick);
        }
        rows.extend((0..self.chosen.len()).map(Row::Chosen));
        rows
    }

    pub fn current(&self) -> Option<Row> {
        self.rows().get(self.cursor).copied()
    }

    /// 行数变了（重拉终端、移除已选）之后把光标收回范围内。
    pub fn clamp(&mut self) {
        self.cursor = self.cursor.min(self.rows().len().saturating_sub(1));
    }

    pub fn up(&mut self) {
        self.cursor = self.cursor.saturating_sub(1);
    }

    pub fn down(&mut self) {
        self.cursor += 1;
        self.clamp();
    }

    pub fn terminal_count(&self) -> usize {
        self.chosen.iter().filter(|e| e.is_terminal()).count()
    }

    pub fn visual_count(&self) -> usize {
        self.chosen.len() - self.terminal_count()
    }

    pub fn is_watched(&self, key: &str) -> bool {
        self.watched.iter().any(|k| k == key)
    }

    pub fn is_chosen(&self, key: &str) -> bool {
        self.chosen.iter().any(|e| e.key() == key)
    }

    /// 空格勾选 / 取消第 `i` 个终端；超过上限时拒绝并留一行提示。
    pub fn toggle_terminal(&mut self, i: usize) {
        let Some(t) = self.terminals.get(i) else {
            return;
        };
        let key = format!("{KEY_TERMINAL}{}", t.shell_id);
        if self.is_watched(&key) {
            self.notice = Some(Notice::AlreadyWatched);
            return;
        }
        if let Some(at) = self.chosen.iter().position(|e| e.key() == key) {
            self.chosen.remove(at);
            self.notice = None;
            return;
        }
        if self.terminal_count() + self.watched_terminals >= self.max_terminals {
            self.notice = Some(Notice::TerminalLimit);
            return;
        }
        let entry = Entry::Terminal {
            shell_id: t.shell_id.clone(),
            label: t.label.clone(),
        };
        self.chosen.push(entry);
        self.notice = None;
    }

    pub fn remove_chosen(&mut self, i: usize) {
        if i < self.chosen.len() {
            self.chosen.remove(i);
            self.notice = None;
            self.clamp();
        }
    }

    /// 空格：终端行勾选，已选行移除，「选择屏幕 / 窗口」行打开小窗。
    pub fn space(&mut self) -> Action {
        match self.current() {
            Some(Row::Terminal(i)) => self.toggle_terminal(i),
            Some(Row::Chosen(i)) => self.remove_chosen(i),
            Some(Row::Pick) => return Action::Pick,
            None => {}
        }
        Action::None
    }

    /// Enter：在「选择屏幕 / 窗口」行打开小窗，其余行确认。
    pub fn enter(&mut self) -> Action {
        if self.current() == Some(Row::Pick) {
            return Action::Pick;
        }
        if self.chosen.is_empty() {
            self.notice = Some(Notice::NeedTargets);
            return Action::None;
        }
        self.notice = None;
        if self.mode == PanelMode::Start {
            self.stage = Stage::Requirement;
        }
        Action::Confirmed
    }

    /// 小窗的 `initial`：现在已选的屏幕 / 窗口和它们的屏蔽裁切。
    pub fn initial(&self) -> Value {
        let mut targets = Vec::new();
        let mut regions = Map::new();
        for entry in &self.chosen {
            if let Entry::Visual { target, regions: r } = entry {
                targets.push(serde_json::to_value(target).unwrap_or_default());
                if let Some(r) = r {
                    regions.insert(target.key.clone(), r.clone());
                }
            }
        }
        json!({ "targets": targets, "regions": regions })
    }

    /// 小窗选完：用它的结果换掉已选里的屏幕 / 窗口（终端不动），去重、跳过已在盯的，
    /// 超过上限的丢掉；返回丢了几个。
    pub fn merge_pick(
        &mut self,
        targets: Vec<PickedTarget>,
        regions: &Map<String, Value>,
    ) -> usize {
        self.chosen.retain(Entry::is_terminal);
        let room = self.max_targets.saturating_sub(self.watched_visual);
        let mut dropped = 0;
        for target in targets {
            if self.is_watched(&target.key) || self.is_chosen(&target.key) {
                continue;
            }
            if self.visual_count() >= room {
                dropped += 1;
                continue;
            }
            let regions = regions.get(&target.key).cloned();
            self.chosen.push(Entry::Visual { target, regions });
        }
        self.notice = (dropped > 0).then_some(Notice::VisualTrimmed(dropped));
        self.clamp();
        dropped
    }

    pub fn specs(&self) -> Vec<Value> {
        self.chosen.iter().map(Entry::spec).collect()
    }

    pub fn requirement_len(&self) -> usize {
        self.requirement.plain().chars().count()
    }

    /// 往工作要求里打字 / 粘贴，到上限就截断并提示；返回是否截断了。
    pub fn type_requirement(&mut self, text: &str) -> bool {
        let room = REQUIREMENT_MAX.saturating_sub(self.requirement_len());
        let clean: String = text.chars().filter(|c| *c != '\r').collect();
        let cut = clean.chars().count() > room;
        let kept: String = clean.chars().take(room).collect();
        self.requirement.insert_str(&kept);
        self.notice = cut.then_some(Notice::TooLong);
        cut
    }

    pub fn requirement_text(&self) -> String {
        self.requirement.plain().trim().to_owned()
    }
}
