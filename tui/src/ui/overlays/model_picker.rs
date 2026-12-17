//! 模型浮层（§4.3，`png/11-model-picker.png`）：左栏目录、右栏详情与思考强度。

use super::*;

/// 模型浮层：停靠在输入框上方，左栏列表、右栏详情和思考强度。
pub fn model(frame: &mut Frame, app: &App, picker: &ModelPicker, body: Rect) {
    let theme = app.theme;
    let g = theme.glyphs();
    let h = MODEL_MAX_H.min(body.height);
    let area = Rect::new(
        1,
        body.bottom().saturating_sub(h),
        body.width.saturating_sub(2),
        h,
    );
    let current = match (&app.model, &app.effort) {
        (Some(m), Some(e)) => format!("{m} · {}", effort_label(e)),
        (Some(m), None) => m.clone(),
        _ => t!("tui:chat.model.default"),
    };
    let block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(
            format!(" {} ", t!("tui:chat.model.title")),
            theme.bold(Tone::Strong),
        ))
        .title(
            Line::from(vec![
                Span::styled(
                    format!(" {}", t!("tui:chat.model.currentLabel")),
                    theme.fg(Tone::Subtle),
                ),
                Span::styled(format!("{current} "), theme.fg(Tone::Accent)),
            ])
            .right_aligned(),
        )
        .title_bottom(keys_hint(
            &theme,
            &[
                (g.arrows_ud, "tui:chat.model.hintPick"),
                (g.arrows_lr, "tui:chat.model.effort"),
                ("Enter", "tui:common.keys.switch"),
                ("tui:common.keys.type", "tui:common.keys.filter"),
                ("Ctrl+R", "tui:chat.model.hintRefresh"),
                ("Esc", "tui:common.keys.close"),
            ],
        ));
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    let rows = picker.rows();
    let groups = rows
        .iter()
        .filter(|r| matches!(r, ModelRow::Header(_)))
        .count();
    let filter = if picker.filter.is_empty() {
        Span::styled(t!("tui:chat.model.filterHint"), theme.fg(Tone::Subtle))
    } else {
        Span::styled(picker.filter.clone(), theme.fg(Tone::Strong))
    };
    let top = spread(
        vec![Span::styled("/ ", theme.fg(Tone::Accent)), filter],
        vec![Span::styled(
            t!(
                "tui:chat.model.count",
                count = picker.models().len(),
                groups = groups
            ),
            theme.fg(Tone::Subtle),
        )],
        usize::from(inner.width),
    );
    frame.render_widget(
        Paragraph::new(top),
        Rect::new(inner.x, inner.y, inner.width, 1),
    );
    let sep = Line::from(Span::styled(
        g.hline.repeat(usize::from(inner.width)),
        theme.fg(Tone::BorderDim),
    ));
    frame.render_widget(
        Paragraph::new(sep),
        Rect::new(inner.x, inner.y + 1, inner.width, 1),
    );
    let list_h = inner.height.saturating_sub(2);
    // 按 u32 算：窗口很宽时 u16 乘百分比会溢出。
    let left_w = (u32::from(inner.width) * u32::from(MODEL_LEFT_PCT) / 100) as u16;
    let left = Rect::new(inner.x, inner.y + 2, left_w, list_h);
    let right = Rect::new(
        inner.x + left_w + 1,
        inner.y + 2,
        inner.width.saturating_sub(left_w + 1),
        list_h,
    );
    let vline: Vec<Line> = (0..list_h)
        .map(|_| Line::from(Span::styled(g.vline, theme.fg(Tone::BorderDim))))
        .collect();
    frame.render_widget(
        Paragraph::new(vline),
        Rect::new(inner.x + left_w, inner.y + 2, 1, list_h),
    );
    model_list(frame, &theme, picker, &rows, left);
    model_detail(frame, &theme, picker, right);
}

pub(super) fn tags(theme: &Theme, m: &crate::models::ModelItem) -> Vec<Span<'static>> {
    let mut out = Vec::new();
    if m.dedicated {
        let text = format!("{} ", t!("tui:chat.model.dedicated"));
        out.push(Span::styled(text, theme.fg(Tone::Warning)));
    }
    if m.vision {
        let text = format!("{} ", t!("tui:chat.model.vision"));
        out.push(Span::styled(text, theme.fg(Tone::Tool)));
    }
    if !m.efforts.is_empty() {
        let text = format!("{} ", t!("tui:chat.thinking"));
        out.push(Span::styled(text, theme.fg(Tone::Violet)));
    }
    out
}

pub(super) fn model_list(
    frame: &mut Frame,
    theme: &Theme,
    picker: &ModelPicker,
    rows: &[ModelRow],
    area: Rect,
) {
    let g = theme.glyphs();
    let w = usize::from(area.width);
    let mut lines = Vec::new();
    let mut focus = 0;
    let mut index = 0;
    let dedicated = t!("tui:chat.model.dedicated");
    let current_tag = format!("  {} ", t!("tui:chat.model.currentTag"));
    let no_tag = " ".repeat(width(&current_tag));
    for row in rows {
        match row {
            ModelRow::Header(name) => {
                let count = picker
                    .items
                    .iter()
                    .filter(|m| {
                        (name.as_str() == dedicated.as_str() && m.dedicated)
                            || (!m.dedicated && m.group.as_deref() == Some(name))
                    })
                    .count();
                lines.push(Line::from(vec![
                    Span::styled(format!(" {name}"), theme.bold(Tone::Muted)),
                    Span::styled(format!("  {count}"), theme.fg(Tone::Subtle)),
                ]));
            }
            ModelRow::Model(i) => {
                let m = &picker.items[*i];
                let here = index == picker.cursor;
                let current = picker.current.as_deref() == Some(m.key.as_str());
                if here {
                    focus = lines.len();
                }
                index += 1;
                let bar = Span::styled(if here { g.bar } else { " " }, theme.fg(Tone::Accent));
                let dot = Span::styled(
                    if current {
                        format!("{} ", g.radio_on)
                    } else {
                        "  ".to_owned()
                    },
                    theme.fg(Tone::Accent),
                );
                let name_style = if here || current {
                    theme.bold(Tone::Strong)
                } else {
                    theme.fg(Tone::Strong)
                };
                let name = truncate(&m.name, NAME_COL - 4);
                let pad = (NAME_COL - 2).saturating_sub(width(&name));
                let mut left = vec![
                    bar,
                    Span::raw(" "),
                    dot,
                    Span::styled(name, name_style),
                    Span::raw(" ".repeat(pad)),
                ];
                left.extend(tags(theme, m));
                let mut right = vec![Span::styled(
                    m.context_label().unwrap_or_default(),
                    theme.fg(Tone::Muted),
                )];
                let tag = if current { &current_tag } else { &no_tag };
                right.push(Span::styled(tag.clone(), theme.fg(Tone::Accent)));
                let line = spread(left, right, w);
                lines.push(if here {
                    fill(line, w, theme.selected())
                } else {
                    line
                });
            }
        }
    }
    let h = usize::from(area.height);
    let skip = (focus + 2).saturating_sub(h);
    frame.render_widget(
        Paragraph::new(lines.into_iter().skip(skip).collect::<Vec<_>>()),
        area,
    );
}

pub(super) fn model_detail(frame: &mut Frame, theme: &Theme, picker: &ModelPicker, area: Rect) {
    let g = theme.glyphs();
    let Some(m) = picker.selected() else {
        frame.render_widget(
            Paragraph::new(Span::styled(
                format!(" {}", t!("tui:chat.model.empty")),
                theme.fg(Tone::Subtle),
            )),
            area,
        );
        return;
    };
    let mut head = vec![
        Span::raw(" "),
        Span::styled(m.name.clone(), theme.bold(Tone::Strong)),
        Span::raw("   "),
    ];
    head.extend(tags(theme, m));
    let mut lines = vec![Line::default(), Line::from(head)];
    if let Some(group) = &m.group {
        lines.push(Line::from(Span::styled(
            format!(" {group}"),
            theme.fg(Tone::Subtle),
        )));
    }
    lines.push(Line::default());
    let w = usize::from(area.width).saturating_sub(2);
    if !m.description.is_empty() {
        for row in crate::text::wrap_plain(&m.description, w) {
            lines.push(Line::from(Span::styled(
                format!(" {row}"),
                theme.fg(Tone::Strong),
            )));
        }
        lines.push(Line::default());
    }
    let kv = |k: &str, v: String| {
        Line::from(vec![
            Span::styled(format!(" {k:<6}"), theme.fg(Tone::Muted)),
            Span::styled(v, theme.fg(Tone::Strong)),
        ])
    };
    if let Some(ctx) = m.context_label() {
        let tokens = t!("tui:chat.model.tokens", ctx = ctx);
        lines.push(kv(t!("tui:chat.model.context").as_str(), tokens));
    }
    let vision = if m.vision {
        "tui:chat.model.supported"
    } else {
        "tui:chat.model.unsupported"
    };
    lines.push(kv(
        t!("tui:chat.model.vision").as_str(),
        crate::i18n::t(vision),
    ));
    if let Some(p) = &m.pricing {
        let price = truncate(p, w.saturating_sub(8));
        lines.push(kv(t!("tui:chat.model.price").as_str(), price));
    }
    lines.push(Line::default());
    if m.efforts.is_empty() {
        lines.push(Line::from(Span::styled(
            format!(" {}", t!("tui:chat.model.noEffort")),
            theme.fg(Tone::Subtle),
        )));
    } else {
        lines.push(Line::from(vec![
            Span::styled(
                format!(" {}  ", t!("tui:chat.model.effort")),
                theme.bold(Tone::Muted),
            ),
            Span::styled(
                t!("tui:chat.model.effortHint", arrows = g.arrows_lr),
                theme.fg(Tone::Subtle),
            ),
        ]));
        let mut chips = vec![Span::raw(" ")];
        for (i, e) in m.efforts.iter().enumerate() {
            let text = format!(" {} ", effort_label(e));
            chips.push(if i == picker.effort {
                Span::styled(text, theme.badge(Tone::Accent, Tone::OnAccent))
            } else {
                Span::styled(text, theme.fg(Tone::Muted))
            });
            chips.push(Span::raw(" "));
        }
        lines.push(Line::from(chips));
        lines.push(Line::from(Span::styled(
            format!(" {}", t!("tui:chat.model.effortNote")),
            theme.fg(Tone::Subtle),
        )));
    }
    lines.push(Line::default());
    let effort = picker
        .effort_key()
        .map(|e| format!(" · {}", effort_label(&e)))
        .unwrap_or_default();
    lines.push(Line::from(vec![
        Span::raw(" "),
        Span::styled(" Enter ", theme.badge(Tone::Accent, Tone::OnAccent)),
        Span::styled(
            format!("  {} ", t!("tui:chat.model.switchTo")),
            theme.fg(Tone::Muted),
        ),
        Span::styled(format!("{}{effort}", m.name), theme.bold(Tone::Strong)),
    ]));
    lines.push(Line::from(Span::styled(
        format!(" {}", t!("tui:chat.model.remember")),
        theme.fg(Tone::Subtle),
    )));
    frame.render_widget(Paragraph::new(lines), area);
}
