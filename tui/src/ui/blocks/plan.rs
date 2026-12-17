//! 方案卡（计划模式）→ 行：对话流里的方案块，和停靠在输入框上方的方案卡共用同一份正文。
//! 内容对照图形版 `PlanCard.tsx`：标题与状态、摘要、步骤、前提假设、待确认问题（带已答的回答）。

use super::*;
use crate::i18n::t;
use crate::plan::{PlanCard, PlanStatus};

/// 状态标签的颜色（同图形版的 run / ok / off / wait 四档）。
pub(crate) fn status_tone(card: &PlanCard) -> Tone {
    match card.status_key() {
        "chat:plan.status.executing" => Tone::Accent,
        "chat:plan.status.completed" | "chat:plan.status.handedOff" => Tone::Success,
        _ if matches!(
            card.effective(),
            PlanStatus::Superseded | PlanStatus::Abandoned
        ) =>
        {
            Tone::Subtle
        }
        _ => Tone::Warning,
    }
}

fn heading(theme: &Theme, text: String, out: &mut Vec<Line<'static>>) {
    out.push(Line::from(vec![
        Span::raw(INDENT),
        Span::styled(text, theme.bold(Tone::Muted)),
    ]));
}

/// 对话流里的方案块：标题行（标记 + 标题 + 状态）再接正文。
pub(super) fn plan_block(theme: &Theme, card: &PlanCard, w: usize, out: &mut Vec<Line<'static>>) {
    let g = theme.glyphs();
    let first = vec![mark(theme, g.todo, Tone::Accent)];
    let body = [
        Span::styled(card.title.clone(), theme.bold(Tone::Strong)),
        Span::styled(
            format!("  {}", t(card.status_key())),
            theme.fg(status_tone(card)),
        ),
    ];
    out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
    plan_body(theme, card, w, None, out);
}

/// 方案正文；`selected` 是停靠卡上选中的问题。返回选中问题在第几行（停靠卡据此露出它）。
pub(crate) fn plan_body(
    theme: &Theme,
    card: &PlanCard,
    w: usize,
    selected: Option<usize>,
    out: &mut Vec<Line<'static>>,
) -> Option<usize> {
    let g = theme.glyphs();
    let pad = vec![Span::raw(INDENT)];
    if !card.summary.trim().is_empty() {
        let body = [Span::styled(
            card.summary.trim().to_owned(),
            theme.fg(Tone::Muted),
        )];
        out.extend(wrap_line(pad.clone(), pad.clone(), &body, w));
    }
    if !card.steps.is_empty() {
        heading(theme, t("chat:plan.steps"), out);
        todo_rows(theme, &card.steps, w, out);
    }
    if !card.assumptions.is_empty() {
        heading(theme, t("chat:plan.assumptions"), out);
        for item in &card.assumptions {
            let first = vec![Span::raw(INDENT), mark(theme, g.bullet, Tone::Subtle)];
            let body = [Span::styled(item.clone(), theme.fg(Tone::Muted))];
            out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
        }
    }
    if card.questions.is_empty() {
        return None;
    }
    let count = format!(
        "{}  ({}/{})",
        t("chat:plan.questionsTitle"),
        card.answered_count(),
        card.questions.len()
    );
    heading(theme, count, out);
    let mut focus = None;
    for (i, (question, answer)) in card.questions.iter().zip(&card.answers).enumerate() {
        let answered = !answer.trim().is_empty();
        let chosen = selected == Some(i);
        if chosen {
            focus = Some(out.len());
        }
        let (glyph, tone) = if answered {
            (g.ok, Tone::Success)
        } else {
            (g.ask, Tone::Warning)
        };
        let style = if chosen {
            theme.bold(Tone::Accent)
        } else {
            theme.fg(Tone::Strong)
        };
        let first = vec![Span::raw(INDENT), mark(theme, glyph, tone)];
        let body = [Span::styled(format!("{}. {question}", i + 1), style)];
        out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
        if answered {
            let first = vec![
                Span::raw(INDENT),
                Span::raw(INDENT),
                Span::styled(format!("{} ", g.result), theme.fg(Tone::BorderDim)),
            ];
            let body = [Span::styled(
                answer.trim().to_owned(),
                theme.fg(Tone::Muted),
            )];
            out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
        }
    }
    focus
}
