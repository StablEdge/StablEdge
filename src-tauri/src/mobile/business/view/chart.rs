//! 手机端的图表降级文本（src/features/chat/chart/chartFallbackText.ts L29 `chartTextForSurface`，
//! 手机端 `CHART_SURFACE_RENDERS.mobile` 为 false，所以就是 L34 `degradeChartFences`）：
//! 已闭合的 ```stabledge-chart 代码块换成 Markdown 表格；校验失败但取得到 columns / rows 退回表格；
//! 都不行（含安全类拒绝）原样保留；未闭合的围栏（流式中途）原样保留。

use serde_json::{Map, Value};

use super::budget::{is_js_space, js_trim, utf16_len};
use super::chart_guards::{check_text, row_lookup, Check, Fail, PLAIN};
use super::chart_spec::{cell_text, validate, Spec, MAX_COLUMNS, TEXT_MAX_CHARS};

/// constants.ts L9 `CHART_FENCE_LANGUAGE`。
const CHART_FENCE_LANGUAGE: &str = "stabledge-chart";
/// constants.ts L26 `CHART_SOURCE_MAX_CHARS`（UTF-16 码元）。
const SOURCE_MAX_CHARS: usize = 200_000;
/// constants.ts L31 `CHART_FALLBACK_TABLE_MAX_ROWS`。
const FALLBACK_MAX_ROWS: usize = 200;
const FENCE_MARKERS: [char; 2] = ['`', '~'];
const FENCE_MIN: usize = 3;
const FENCE_MAX_INDENT: usize = 3;
const LINE: char = '\n';
const MD_PIPE: &str = "|";
const MD_PIPE_ESCAPED: &str = "\\|";
const MD_RULE: &str = "---";
const MD_CELL_JOINER: &str = " | ";
const MD_BOLD: &str = "**";

/// chartFallbackText.ts L15 `CHART_FENCE_OPEN_RE`
/// `^ {0,3}(`{3,}|~{3,})\s*stabledge-chart\b.*$`：返回开围栏（同一字符连续 ≥3 个）。
/// `.` 不认行终止符，所以行内余下部分不能有 `\r`、U+2028、U+2029。
fn fence_open(line: &str) -> Option<&str> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > FENCE_MAX_INDENT {
        return None;
    }
    let rest = &line[indent..];
    let marker = rest.chars().next().filter(|c| FENCE_MARKERS.contains(c))?;
    let run = rest.len() - rest.trim_start_matches(marker).len();
    if run < FENCE_MIN {
        return None;
    }
    let after = rest[run..].trim_start_matches(is_js_space);
    let tail = after.strip_prefix(CHART_FENCE_LANGUAGE)?;
    let bounded = tail
        .chars()
        .next()
        .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
    let single = !tail.contains(['\r', '\u{2028}', '\u{2029}']);
    (bounded && single).then_some(&rest[..run])
}

/// chartFallbackText.ts L17 `closesFence`。
fn closes_fence(line: &str, marker: &str) -> bool {
    let trimmed = js_trim(line);
    let first = marker.chars().next();
    trimmed.len() >= marker.len() && trimmed.chars().all(|c| Some(c) == first)
}

/// chartTable.ts L41 `mdCell`：`|` 转义、`\r?\n` 换成空格。
fn md_cell(text: &str) -> String {
    text.replace(MD_PIPE, MD_PIPE_ESCAPED)
        .replace("\r\n", " ")
        .replace(LINE, " ")
}

/// chartTable.ts L46 `tableToMarkdown`。
fn table_to_markdown(header: &[String], rows: &[Vec<Value>]) -> String {
    let row_line = |cells: Vec<String>| format!("| {} |", cells.join(MD_CELL_JOINER));
    let mut lines = vec![
        row_line(header.iter().map(|cell| md_cell(cell)).collect()),
        row_line(header.iter().map(|_| MD_RULE.to_owned()).collect()),
    ];
    for row in rows {
        lines.push(row_line(
            row.iter().map(|cell| md_cell(&cell_text(cell))).collect(),
        ));
    }
    lines.join("\n")
}

/// chartTable.ts L56 `chartSpecToMarkdownTable`（表头 L12 `headerOf`：`label (unit)`）。
fn spec_to_markdown(spec: &Spec) -> String {
    let mut head = Vec::new();
    if let Some(title) = spec.title.as_deref().filter(|title| !title.is_empty()) {
        head.push(format!("{MD_BOLD}{}{MD_BOLD}", md_cell(title)));
    }
    if let Some(unit) = spec.unit.as_deref().filter(|unit| !unit.is_empty()) {
        head.push(format!("({})", md_cell(unit)));
    }
    let header: Vec<String> = spec
        .columns
        .iter()
        .map(|column| match column.unit.as_deref() {
            Some(unit) => format!("{} ({unit})", column.label),
            None => column.label.clone(),
        })
        .collect();
    let table = table_to_markdown(&header, &spec.rows);
    if head.is_empty() {
        table
    } else {
        format!("{}\n\n{table}", head.join(" "))
    }
}

/// parseChartSource.ts L28 `salvageCell`（`None` 为 undefined）。
fn salvage_cell(value: Option<&Value>) -> Check<Value> {
    match value {
        None | Some(Value::Null) => Ok(Value::Null),
        Some(number @ Value::Number(_)) => Ok(number.clone()),
        Some(Value::String(text)) => check_text(text, TEXT_MAX_CHARS).map(Value::String),
        Some(_) => Err(PLAIN),
    }
}

/// parseChartSource.ts L35 `salvageKey`：(key, label)。
fn salvage_key(column: &Value) -> Check<(String, String)> {
    let (key, label) = match column {
        Value::String(key) => (key, key),
        Value::Object(column) => match column.get("key") {
            Some(Value::String(key)) => match column.get("label") {
                Some(Value::String(label)) => (key, label),
                _ => (key, key),
            },
            _ => return Err(PLAIN),
        },
        _ => return Err(PLAIN),
    };
    Ok((key.clone(), check_text(label, TEXT_MAX_CHARS)?))
}

fn salvage_row(row: &Value, keys: &[String]) -> Check<Vec<Value>> {
    match row {
        Value::Array(cells) => (0..keys.len())
            .map(|index| salvage_cell(cells.get(index)))
            .collect(),
        Value::Object(row) => keys
            .iter()
            .map(|key| salvage_cell(row_lookup(row, key)?))
            .collect(),
        _ => Err(PLAIN),
    }
}

/// parseChartSource.ts L50 `salvageTable`：(表头, 行)，任何一处可疑就整体放弃。
fn salvage_table(raw: &Map<String, Value>) -> Option<(Vec<String>, Vec<Vec<Value>>)> {
    let columns = raw.get("columns").and_then(Value::as_array)?;
    let rows = raw.get("rows").and_then(Value::as_array)?;
    if columns.is_empty() || columns.len() > MAX_COLUMNS {
        return None;
    }
    let keys: Vec<(String, String)> = columns.iter().map(salvage_key).collect::<Check<_>>().ok()?;
    let names: Vec<String> = keys.iter().map(|(key, _)| key.clone()).collect();
    let rows = rows.iter().take(FALLBACK_MAX_ROWS);
    let rows = rows.map(|row| salvage_row(row, &names));
    let rows = rows.collect::<Check<_>>().ok()?;
    let header = keys.into_iter().map(|(_, label)| label).collect();
    Some((header, rows))
}

/// chartFallbackText.ts L22 `chartAsText` + parseChartSource.ts L66 `parseUncached`：
/// `None` 为原代码块不动。
fn chart_as_text(source: &str) -> Option<String> {
    if utf16_len(source) > SOURCE_MAX_CHARS {
        return None;
    }
    let raw: Value = serde_json::from_str(source).ok()?;
    match validate(&raw) {
        Ok(spec) => Some(spec_to_markdown(&spec)),
        Err(Fail(true)) => None,
        Err(Fail(false)) => {
            let (header, rows) = salvage_table(raw.as_object()?)?;
            Some(table_to_markdown(&header, &rows))
        }
    }
}

/// chartFallbackText.ts L34 `degradeChartFences`：手机端 Agent 正文里的图表块降级成表格文本。
pub fn chart_text_for_mobile(text: &str) -> String {
    if !text.contains(CHART_FENCE_LANGUAGE) {
        return text.to_owned();
    }
    let lines: Vec<&str> = text.split(LINE).collect();
    let mut out: Vec<String> = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let Some(marker) = fence_open(lines[index]) else {
            out.push(lines[index].to_owned());
            index += 1;
            continue;
        };
        let close = lines[index + 1..]
            .iter()
            .position(|line| closes_fence(line, marker));
        let Some(end) = close.map(|at| index + 1 + at) else {
            out.extend(lines[index..].iter().map(|line| (*line).to_owned()));
            break;
        };
        match chart_as_text(&lines[index + 1..end].join("\n")) {
            Some(replaced) => out.push(replaced),
            None => out.extend(lines[index..=end].iter().map(|line| (*line).to_owned())),
        }
        index = end + 1;
    }
    out.join("\n")
}
