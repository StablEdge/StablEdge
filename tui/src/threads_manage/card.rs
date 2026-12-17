//! 删除、分叉前的确认卡的状态和按键：内容取自宿主确认码附带的对话概要，画在
//! `ui::overlays::threads_manage_view`。

use crossterm::event::{KeyCode, KeyEvent};
use serde_json::Value;

use crate::msg::RemoteError;
use crate::protocol::threads_manage::{codes, FIELD_FORK, FIELD_THREAD};

/// 卡是为哪件事弹的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CardKind {
    Delete,
    /// 分叉；`worktree_available` 时卡上多一个 W（在独立工作树中分叉，只有项目对话能）。
    Fork {
        worktree_available: bool,
    },
}

/// 删除 / 分叉前的确认卡（`Overlay::ThreadsManage`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManageCard {
    pub kind: CardKind,
    pub id: String,
    /// 宿主存的标题；空串是未命名。
    pub title: String,
    pub msg_count: u64,
    /// 宿主原样给的更新时间（`clock::updated` 认的格式）。
    pub updated_at: Value,
    /// 这条对话正在跑一轮：删除时宿主先停掉再删；分叉只复制到上一条已结束的回答。
    pub busy: bool,
    /// 宿主给的确认文案（按本端语言渲染）。
    pub prompt: String,
}

impl ManageCard {
    /// 从删除的第一次应答里取：是确认码才有卡；概要缺字段时按 `id`、空标题补上。
    pub fn from_error(error: &RemoteError, id: &str) -> Option<Self> {
        Self::parse(error, id, CardKind::Delete)
    }

    /// 从分叉的第一次应答里取：确认码附带的 `fork.worktree_available` 决定有没有 W。
    pub fn fork_from_error(error: &RemoteError, id: &str) -> Option<Self> {
        let worktree_available = error.extra[FIELD_FORK]
            .get("worktree_available")
            .and_then(Value::as_bool)
            == Some(true);
        Self::parse(error, id, CardKind::Fork { worktree_available })
    }

    fn parse(error: &RemoteError, id: &str, kind: CardKind) -> Option<Self> {
        if error.code != codes::CONFIRM_REQUIRED {
            return None;
        }
        let thread = &error.extra[FIELD_THREAD];
        let text = |key: &str| thread.get(key).and_then(Value::as_str).map(str::to_owned);
        Some(Self {
            kind,
            id: text("id")
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| id.to_owned()),
            title: text("title").unwrap_or_default(),
            msg_count: thread.get("msg_count").and_then(Value::as_u64).unwrap_or(0),
            updated_at: thread.get("updated_at").cloned().unwrap_or(Value::Null),
            busy: thread.get("busy").and_then(Value::as_bool) == Some(true),
            prompt: error.to_string(),
        })
    }

    /// 卡标题的语言键。
    pub fn title_key(&self) -> &'static str {
        match self.kind {
            CardKind::Delete => "tui:threads.delete.title",
            CardKind::Fork { .. } => "tui:threads.fork.title",
        }
    }

    /// 在跑时补的那句提醒的语言键。
    pub fn busy_key(&self) -> &'static str {
        match self.kind {
            CardKind::Delete => "tui:threads.delete.busy",
            CardKind::Fork { .. } => "tui:threads.fork.busy",
        }
    }

    /// 卡底和输入框提示行列的键（键名 → 说明的语言键）。
    pub fn keys(&self) -> Vec<(&'static str, &'static str)> {
        let mut keys = match self.kind {
            CardKind::Delete => vec![("Y / Enter", "tui:threads.delete.confirmKey")],
            CardKind::Fork { worktree_available } => {
                let mut keys = vec![("Y / Enter", "tui:threads.fork.confirmKey")];
                if worktree_available {
                    keys.push(("W", "tui:threads.fork.worktreeKey"));
                }
                keys
            }
        };
        keys.push(("N / Esc", "tui:common.keys.cancel"));
        keys
    }
}

/// 卡上一次按键的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CardKey {
    Confirm,
    /// 在独立工作树中分叉（只有分叉卡、且宿主说能时才有）。
    ConfirmWorktree,
    Cancel,
    /// 别的键：卡留着。
    Keep,
}

/// Y / Enter 确认，N / Esc 取消，分叉卡能用工作树时 W 在工作树中分叉；别的键不动（删除不可撤销，
/// 不让误触的键算确认）。
pub(super) fn card_key(kind: CardKind, key: &KeyEvent) -> CardKey {
    match key.code {
        KeyCode::Char('y' | 'Y') | KeyCode::Enter => CardKey::Confirm,
        KeyCode::Char('n' | 'N') | KeyCode::Esc => CardKey::Cancel,
        KeyCode::Char('w' | 'W')
            if kind
                == (CardKind::Fork {
                    worktree_available: true,
                }) =>
        {
            CardKey::ConfirmWorktree
        }
        _ => CardKey::Keep,
    }
}
