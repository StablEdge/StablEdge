//! 输入框的数据（设计稿 §1、§4.4）：多行文字 + 原子的能力标签、光标、输入历史。
//! 只管数据，画在 `ui::composer`。

/// 办公室里 `@` 补全选中的成员（支3）：`id` 是角色 id，发送时收进 `team.direct_member_ids`。
pub const CHIP_MEMBER: &str = "member";

/// 被引用的能力（「/」浮层里选中的）或办公室成员，在输入框里是一个整体。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chip {
    /// pack / skill / plugin / mcp / cli / member
    pub kind: String,
    /// 引用目标（宿主 `capabilities.list` 的 `id`），发消息时用。
    pub id: String,
    /// 显示名。
    pub name: String,
    pub available: bool,
}

impl Chip {
    /// 种类显示名（标签里的第一个字）。MCP / CLI 是专名，不翻译。
    pub fn kind_label(&self) -> String {
        match self.kind.as_str() {
            "pack" => t!("tui:chat.chip.pack"),
            "skill" => t!("tui:chat.chip.skill"),
            "plugin" => t!("tui:chat.chip.plugin"),
            "mcp" => "MCP".to_owned(),
            "cli" => "CLI".to_owned(),
            CHIP_MEMBER => t!("tui:team.chip.member"),
            _ => t!("tui:chat.chip.other"),
        }
    }

    /// 发出去的写法，与图形版一致：技能 `#名字`，成员 `@名字`，其他 `<种类:[名字]>`。
    fn serialize(&self) -> String {
        match self.kind.as_str() {
            "skill" => format!("#{}", self.id),
            CHIP_MEMBER => format!("@{}", self.name),
            kind => format!("<{kind}:[{}]>", self.id),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Item {
    Char(char),
    Chip(Chip),
}

/// 输入历史最多记多少条。
const HISTORY_MAX: usize = 200;

#[derive(Default)]
pub struct Editor {
    pub items: Vec<Item>,
    /// 光标在第几个元素前面。
    pub cursor: usize,
    history: Vec<String>,
    /// 正在翻第几条历史（从新到旧）；`None` 是没在翻。
    browsing: Option<usize>,
    /// 翻历史前没发的草稿。
    draft: Vec<Item>,
}

/// 发出去的内容：正文（标签已序列化进去，技能是 `#名字`）。
pub struct Outgoing {
    pub text: String,
    /// 有不可用的标签（发送时提示「这个标签不会生效」）。
    pub has_disabled: bool,
    /// 成员标签的角色 id，按先后去重（办公室里直接派活）。
    pub member_ids: Vec<String>,
}

impl Editor {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn clear(&mut self) {
        self.items.clear();
        self.cursor = 0;
        self.browsing = None;
    }

    pub fn insert_char(&mut self, ch: char) {
        self.items.insert(self.cursor, Item::Char(ch));
        self.cursor += 1;
    }

    pub fn insert_str(&mut self, text: &str) {
        for ch in text.chars().filter(|c| *c != '\r') {
            self.insert_char(if ch == '\t' { ' ' } else { ch });
        }
    }

    pub fn insert_chip(&mut self, chip: Chip) {
        self.items.insert(self.cursor, Item::Chip(chip));
        self.cursor += 1;
        self.insert_char(' ');
    }

    pub fn backspace(&mut self) {
        if self.cursor > 0 {
            self.cursor -= 1;
            self.items.remove(self.cursor);
        }
    }

    pub fn delete(&mut self) {
        if self.cursor < self.items.len() {
            self.items.remove(self.cursor);
        }
    }

    pub fn left(&mut self) {
        self.cursor = self.cursor.saturating_sub(1);
    }

    pub fn right(&mut self) {
        self.cursor = (self.cursor + 1).min(self.items.len());
    }

    fn is_newline(&self, i: usize) -> bool {
        matches!(self.items.get(i), Some(Item::Char('\n')))
    }

    /// 当前行的开头。
    pub fn line_start(&self) -> usize {
        (0..self.cursor)
            .rev()
            .find(|&i| self.is_newline(i))
            .map_or(0, |i| i + 1)
    }

    pub fn line_end(&self) -> usize {
        (self.cursor..self.items.len())
            .find(|&i| self.is_newline(i))
            .unwrap_or(self.items.len())
    }

    pub fn home(&mut self) {
        self.cursor = self.line_start();
    }

    pub fn end(&mut self) {
        self.cursor = self.line_end();
    }

    /// 上一行同一列；已在首行返回 false（调用方去翻历史）。
    pub fn up(&mut self) -> bool {
        let start = self.line_start();
        if start == 0 {
            return false;
        }
        let col = self.cursor - start;
        self.cursor = start - 1;
        let prev_start = self.line_start();
        self.cursor = (prev_start + col).min(start - 1);
        true
    }

    pub fn down(&mut self) -> bool {
        let end = self.line_end();
        if end == self.items.len() {
            return false;
        }
        let col = self.cursor - self.line_start();
        self.cursor = end + 1;
        let next_end = self.line_end();
        self.cursor = (end + 1 + col).min(next_end);
        true
    }

    /// 光标紧挨着（左边）的标签：反显提示「再按 Backspace 就删它」。
    pub fn chip_before_cursor(&self) -> Option<&Chip> {
        match self.cursor.checked_sub(1).and_then(|i| self.items.get(i)) {
            Some(Item::Chip(chip)) => Some(chip),
            _ => None,
        }
    }

    /// 光标之前的纯文字（「/」浮层判断触发用）。
    pub fn text_before_cursor(&self) -> String {
        self.items[..self.cursor]
            .iter()
            .map(|i| match i {
                Item::Char(c) => *c,
                Item::Chip(_) => ' ',
            })
            .collect()
    }

    /// 只有文字时的全文（命令解析用）。
    pub fn plain(&self) -> String {
        self.items
            .iter()
            .map(|i| match i {
                Item::Char(c) => c.to_string(),
                Item::Chip(chip) => chip.serialize(),
            })
            .collect()
    }

    /// 把光标前的 `n` 个字删掉（选中能力时去掉打的 `/筛选词`）。
    pub fn remove_before(&mut self, n: usize) {
        let n = n.min(self.cursor);
        self.items.drain(self.cursor - n..self.cursor);
        self.cursor -= n;
    }

    pub fn set_text(&mut self, text: &str) {
        self.clear();
        self.insert_str(text);
    }

    /// 取出要发的内容并清空；记进历史。
    pub fn take(&mut self) -> Outgoing {
        let text = self.plain().trim().to_owned();
        let has_disabled = self
            .items
            .iter()
            .any(|i| matches!(i, Item::Chip(c) if !c.available));
        let mut member_ids: Vec<String> = Vec::new();
        for item in &self.items {
            if let Item::Chip(chip) = item {
                if chip.kind == CHIP_MEMBER && !member_ids.contains(&chip.id) {
                    member_ids.push(chip.id.clone());
                }
            }
        }
        self.remember(&text);
        self.clear();
        Outgoing {
            text,
            has_disabled,
            member_ids,
        }
    }

    fn remember(&mut self, text: &str) {
        if text.is_empty() || self.history.last().is_some_and(|l| l == text) {
            return;
        }
        self.history.push(text.to_owned());
        if self.history.len() > HISTORY_MAX {
            self.history.remove(0);
        }
    }

    /// 翻历史：`older` 为真往旧翻。翻到头返回 false。
    pub fn browse(&mut self, older: bool) -> bool {
        let next = match (self.browsing, older) {
            (None, true) if !self.history.is_empty() => {
                self.draft = self.items.clone();
                Some(0)
            }
            (Some(i), true) if i + 1 < self.history.len() => Some(i + 1),
            (Some(0), false) => None,
            (Some(i), false) => Some(i - 1),
            _ => return false,
        };
        self.browsing = next;
        let items = match next {
            Some(i) => self.history[self.history.len() - 1 - i]
                .chars()
                .map(Item::Char)
                .collect(),
            None => std::mem::take(&mut self.draft),
        };
        self.items = items;
        self.cursor = self.items.len();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_lines_and_chips() {
        let mut e = Editor::default();
        e.insert_str("ab\ncd");
        assert!(e.up());
        assert_eq!(e.cursor, 2);
        assert!(e.down());
        assert_eq!(e.cursor, 5);
        e.insert_chip(Chip {
            kind: "skill".into(),
            id: "pptx".into(),
            name: "pptx".into(),
            available: true,
        });
        assert!(e.chip_before_cursor().is_none());
        e.backspace();
        assert!(e.chip_before_cursor().is_some());
        e.backspace();
        assert_eq!(e.plain(), "ab\ncd");
    }

    #[test]
    fn take_serializes_and_history_browses() {
        let mut e = Editor::default();
        e.insert_chip(Chip {
            kind: "mcp".into(),
            id: "github".into(),
            name: "GitHub".into(),
            available: true,
        });
        e.insert_chip(Chip {
            kind: "skill".into(),
            id: "pptx".into(),
            name: "演示文稿".into(),
            available: true,
        });
        e.insert_str("做个稿");
        let out = e.take();
        assert_eq!(out.text, "<mcp:[github]> #pptx 做个稿");
        assert!(!out.has_disabled);
        assert!(e.is_empty());
        e.insert_str("草稿");
        assert!(e.browse(true));
        assert_eq!(e.plain(), "<mcp:[github]> #pptx 做个稿");
        assert!(!e.browse(true));
        assert!(e.browse(false));
        assert_eq!(e.plain(), "草稿");
    }
}
