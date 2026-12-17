//! 标注模型（移植 `annotationModel.ts`）：已落定的标注列表（同时就是撤销栈）+ 正在画的一笔草稿。
//!
//! 坐标是本屏物理像素，和选区同一坐标系；线宽、笔径落笔时已换成物理像素存进标注本身，
//! 预览和导出照同一份数据重画，结果一致。
//!
//! 文字标注不走拖动：点一下开一个输入中的 [`TextDraft`]（移植 `useTextDraft.ts`），Enter / 点别处落定、
//! Esc 放弃。它也放在 [`Annotations`] 里：清空、撤销、“有没有标注”都把它算进去，和网页版一致。

use super::constants::MIN_SHAPE_PX;
use super::geometry::Point;
use super::tools::Ink;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Annotation {
    Rect {
        from: Point,
        to: Point,
        ink: Ink,
        width: i32,
    },
    Arrow {
        from: Point,
        to: Point,
        ink: Ink,
        width: i32,
    },
    /// 涂抹马赛克：画笔经过的点（按顺序）与画笔直径。
    Mosaic { points: Vec<Point>, brush: i32 },
    /// 框选马赛克：`from`→`to` 张成的矩形内整块打码。
    MosaicBox { from: Point, to: Point },
    /// 单行文字：`at` 是文字框左上角，字号是物理像素。
    Text {
        at: Point,
        text: String,
        ink: Ink,
        font_px: i32,
    },
}

impl Annotation {
    /// 草稿延伸到 `point`：矩形 / 箭头 / 框选马赛克改终点，涂抹马赛克追加一点（和上一点重合时不加）。
    /// 返回有没有变化。
    pub(crate) fn extend(&mut self, point: Point) -> bool {
        match self {
            Annotation::Rect { to, .. }
            | Annotation::Arrow { to, .. }
            | Annotation::MosaicBox { to, .. } => {
                let changed = *to != point;
                *to = point;
                changed
            }
            Annotation::Mosaic { points, .. } => {
                if points.last() == Some(&point) {
                    return false;
                }
                points.push(point);
                true
            }
            Annotation::Text { .. } => false,
        }
    }

    /// 值不值得留下：矩形与框选马赛克两边、箭头长度不小于 [`MIN_SHAPE_PX`]；涂抹马赛克至少一点。
    pub(crate) fn is_meaningful(&self) -> bool {
        match self {
            Annotation::Rect { from, to, .. } | Annotation::MosaicBox { from, to } => {
                (to.x - from.x).abs() >= MIN_SHAPE_PX && (to.y - from.y).abs() >= MIN_SHAPE_PX
            }
            Annotation::Arrow { from, to, .. } => {
                let (dx, dy) = (f64::from(to.x - from.x), f64::from(to.y - from.y));
                dx.hypot(dy) >= f64::from(MIN_SHAPE_PX)
            }
            Annotation::Mosaic { points, .. } => !points.is_empty(),
            Annotation::Text { text, .. } => !text.trim().is_empty(),
        }
    }
}

/// 输入中的文字。插入点始终在末尾：只支持接着打字和退格（单行短标注够用，省掉光标移动和选中）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TextDraft {
    pub(crate) at: Point,
    pub(crate) value: String,
    pub(crate) ink: Ink,
    pub(crate) font_px: i32,
}

impl TextDraft {
    /// 接一个字；控制字符（回车、退格、Tab 等）不进文字，返回 `false`。
    pub(crate) fn push(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        self.value.push(ch);
        true
    }

    /// 删最后一个字；已经空了返回 `false`。
    pub(crate) fn backspace(&mut self) -> bool {
        self.value.pop().is_some()
    }

    fn into_annotation(self) -> Annotation {
        Annotation::Text {
            at: self.at,
            text: self.value,
            ink: self.ink,
            font_px: self.font_px,
        }
    }
}

/// 一次会话的全部标注。
#[derive(Debug, Default)]
pub(crate) struct Annotations {
    items: Vec<Annotation>,
    draft: Option<Annotation>,
    text: Option<TextDraft>,
}

impl Annotations {
    /// 按下：开始一笔。
    pub(crate) fn begin(&mut self, annotation: Annotation) {
        self.draft = Some(annotation);
    }

    /// 拖动：草稿延伸到这一点；没有草稿或没变化返回 `false`。
    pub(crate) fn extend(&mut self, point: Point) -> bool {
        self.draft.as_mut().is_some_and(|draft| draft.extend(point))
    }

    /// 松手：草稿够大就落定，否则丢弃。返回有没有草稿（要不要重画）。
    pub(crate) fn finish(&mut self) -> bool {
        let Some(draft) = self.draft.take() else {
            return false;
        };
        if draft.is_meaningful() {
            self.items.push(draft);
        }
        true
    }

    /// 撤销：先丢输入中的文字和正在画的草稿，再按后进先出弹出。返回有没有变化。
    pub(crate) fn undo(&mut self) -> bool {
        self.text.take().is_some() || self.draft.take().is_some() || self.items.pop().is_some()
    }

    pub(crate) fn reset(&mut self) {
        self.items.clear();
        self.draft = None;
        self.text = None;
    }

    /// 有没有任何标注（含正在画的一笔和输入中的文字）；有标注时选区不再整体移动或重新框选。
    pub(crate) fn any(&self) -> bool {
        !self.items.is_empty() || self.draft.is_some() || self.text.is_some()
    }

    /// 在 `at` 开始输入文字。
    pub(crate) fn open_text(&mut self, at: Point, ink: Ink, font_px: i32) {
        self.text = Some(TextDraft {
            at,
            value: String::new(),
            ink,
            font_px,
        });
    }

    pub(crate) fn text(&self) -> Option<&TextDraft> {
        self.text.as_ref()
    }

    pub(crate) fn text_mut(&mut self) -> Option<&mut TextDraft> {
        self.text.as_mut()
    }

    /// 落定输入中的文字：去掉首尾空白后为空就丢掉。返回有没有输入中的文字（要不要重画）。
    pub(crate) fn commit_text(&mut self) -> bool {
        let Some(text) = self.text.take() else {
            return false;
        };
        let annotation = text.into_annotation();
        if annotation.is_meaningful() {
            self.items.push(annotation);
        }
        true
    }

    /// 放弃输入中的文字；返回有没有。
    pub(crate) fn discard_text(&mut self) -> bool {
        self.text.take().is_some()
    }

    /// 要画出来的全部标注：已落定的 + 草稿，后画的盖住先画的。
    pub(crate) fn visible(&self) -> impl Iterator<Item = &Annotation> {
        self.items.iter().chain(self.draft.as_ref())
    }

    pub(crate) fn draft(&self) -> Option<&Annotation> {
        self.draft.as_ref()
    }
}

#[cfg(test)]
#[path = "annotation_tests.rs"]
mod tests;
