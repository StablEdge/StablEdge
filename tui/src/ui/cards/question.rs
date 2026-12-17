//! Agent 提问卡（`png/05-question.png`）：单选 / 多选、推荐、其他、下一题预告。

use super::*;

pub(super) fn question(theme: &Theme, q: &Question, inner: usize) -> Card {
    let g = theme.glyphs();
    let open = q.open();
    let at = open[q.index.min(open.len() - 1)];
    let item = &q.questions[at];
    let st = &q.state[at];
    let multiple = q.multiple(at);
    let mut body = vec![
        Line::default(),
        padded(vec![Span::styled(
            s(item, "question").to_owned(),
            theme.bold(Tone::Strong),
        )]),
        padded(vec![Span::styled(
            crate::i18n::t(if multiple {
                "tui:chat.question.multipleHint"
            } else {
                "tui:chat.question.singleHint"
            }),
            theme.fg(Tone::Subtle),
        )]),
        Line::default(),
    ];
    let labels = option_labels(item);
    let options = item.get("options").and_then(Value::as_array);
    // 单选还没点过时，光标所在那项就是 Enter 会交的答案，圆点跟着光标亮（稿子 05）。
    let none_picked = !st.picked.iter().any(|&p| p);
    for (i, label) in labels.iter().enumerate() {
        let here = st.cursor == i;
        let on = st.picked[i] || (!multiple && none_picked && here);
        let glyph = match (multiple, on) {
            (true, true) => g.check_on,
            (true, false) => g.check_off,
            (false, true) => g.radio_on,
            (false, false) => g.radio_off,
        };
        let opt = options.and_then(|o| o.get(i));
        let mut spans = vec![
            Span::styled(
                if here {
                    g.bar.to_owned()
                } else {
                    " ".to_owned()
                },
                theme.fg(Tone::Accent),
            ),
            Span::styled(format!(" {:<3}", i + 1), theme.fg(Tone::Muted)),
            Span::styled(
                format!("{glyph} "),
                theme.fg(if on || here {
                    Tone::Accent
                } else {
                    Tone::Muted
                }),
            ),
            Span::styled(
                label.clone(),
                if here {
                    theme.bold(Tone::Strong)
                } else {
                    theme.fg(Tone::Strong)
                },
            ),
        ];
        if opt
            .and_then(|o| o.get("recommended"))
            .and_then(Value::as_bool)
            == Some(true)
        {
            let text = format!("  {}", t!("tui:chat.question.recommended"));
            spans.push(Span::styled(text, theme.fg(Tone::Success)));
        }
        let desc = opt.map(|o| s(o, "description")).unwrap_or_default();
        if !desc.is_empty() {
            let room = inner.saturating_sub(spans_width(&spans) + 2);
            spans.push(Span::styled(
                format!("  {}", one_line(desc, room)),
                theme.fg(Tone::Subtle),
            ));
        }
        let line = Line::from(spans);
        body.push(if here {
            fill(line, inner + PAD.len(), theme.selected())
        } else {
            line
        });
    }
    let here = st.cursor >= labels.len();
    let other_style: Style = if st.other.is_empty() {
        theme.fg(Tone::Subtle).add_modifier(Modifier::ITALIC)
    } else {
        theme.bold(Tone::Strong)
    };
    let other = if st.other.is_empty() {
        t!("tui:chat.question.typeDirectly")
    } else {
        st.other.clone()
    };
    let line = Line::from(vec![
        Span::styled(
            if here {
                g.bar.to_owned()
            } else {
                " ".to_owned()
            },
            theme.fg(Tone::Accent),
        ),
        Span::styled(format!(" {:<3}", labels.len() + 1), theme.fg(Tone::Muted)),
        Span::styled(
            format!(
                "{} ",
                if st.other.is_empty() {
                    g.radio_off
                } else {
                    g.radio_on
                }
            ),
            theme.fg(Tone::Muted),
        ),
        Span::styled(t!("tui:chat.question.otherLabel"), theme.fg(Tone::Strong)),
        Span::styled(other, other_style),
    ]);
    body.push(if here {
        fill(line, inner + PAD.len(), theme.selected())
    } else {
        line
    });
    body.push(Line::from(vec![
        Span::raw(" ".repeat(PAD.len() + 9)),
        Span::styled(
            g.hline.repeat(inner.saturating_sub(12).min(40)),
            theme.fg(Tone::BorderDim),
        ),
    ]));
    if let Some(&next) = open.get(q.index + 1) {
        let nq = &q.questions[next];
        let kind = crate::i18n::t(if q.multiple(next) {
            "tui:chat.question.multiple"
        } else {
            "tui:chat.question.single"
        });
        let opts: Vec<String> = option_labels(nq)
            .iter()
            .map(|l| {
                format!(
                    "{} {l}",
                    if q.multiple(next) {
                        g.check_off
                    } else {
                        g.radio_off
                    }
                )
            })
            .collect();
        body.push(Line::default());
        body.push(padded(vec![
            Span::styled(
                format!("{}  ", t!("tui:chat.question.next")),
                theme.fg(Tone::Muted),
            ),
            Span::styled(
                one_line(s(nq, "question"), inner / 2),
                theme.fg(Tone::Muted),
            ),
            Span::styled(
                format!("   {kind} · {}", one_line(&opts.join("  "), inner / 2)),
                theme.fg(Tone::Subtle),
            ),
        ]));
    }
    if open.len() > 1 {
        body.push(padded(vec![Span::styled(
            t!("tui:chat.question.tabHint"),
            theme.fg(Tone::Subtle),
        )]));
    }
    body.push(Line::default());
    let n = labels.len();
    let direct = format!("1-{n}");
    Card {
        tone: Tone::Accent,
        title: Line::from(vec![
            Span::styled(
                format!(" {} {} ", g.ask, t!("tui:chat.question.title")),
                theme.badge(Tone::Accent, Tone::OnAccent),
            ),
            Span::styled(
                format!(
                    "  {} ",
                    t!(
                        "tui:chat.question.progress",
                        index = q.index + 1,
                        total = open.len()
                    )
                ),
                theme.fg(Tone::Muted),
            ),
        ]),
        right: Line::from(Span::styled(
            format!(" {} ", t!("tui:chat.question.resumes")),
            theme.fg(Tone::Subtle),
        )),
        bottom: keys_hint(
            theme,
            &[
                (g.arrows_ud, "tui:common.keys.select"),
                ("Enter", "tui:common.keys.confirm"),
                (&direct, "tui:common.keys.pick"),
                (
                    "tui:chat.question.typeDirectly",
                    "tui:chat.question.fillsOther",
                ),
                ("Tab", "tui:chat.question.next"),
                ("Esc", "tui:chat.question.skip"),
            ],
        ),
        body,
        bg: None,
        focus: None,
    }
}
