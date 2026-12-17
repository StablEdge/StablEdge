//! 图表块校验（src/features/chat/chart/validateChartSpec.ts L178 `buildSpec`），上限见 constants.ts。
//! 入参是 `JSON.parse` 的结果，只关心「通过 / 安全类失败 / 其它失败」（见 chart_guards.rs）。

use serde_json::{Map, Value};

use super::budget::js_number_text;
use super::chart_guards::{
    check_text, optional_text, reject_unknown_keys, require_text, row_lookup, Check, PLAIN,
};

const CHART_SPEC_VERSION: f64 = 1.0;
const MAX_ROWS: usize = 500;
const MAX_SERIES: usize = 12;
const MAX_POINTS: usize = 2000;
const TITLE_MAX_CHARS: usize = 120;
pub const TEXT_MAX_CHARS: usize = 80;
pub const MAX_COLUMNS: usize = 16;
const CHART_TYPES: &[&str] = &["bar", "line", "pie", "scatter", "heatmap"];
const COLUMN_TYPES: &[&str] = &["number", "string", "time"];
const COLUMN_KEYS: &[&str] = &["key", "label", "type", "unit"];
const SPEC_KEYS: &[&str] = &[
    "v", "type", "title", "unit", "columns", "rows", "x", "y", "series", "value", "stack",
];
const TYPE_NUMBER: &str = "number";
const TYPE_STRING: &str = "string";

#[derive(Debug)]
pub struct Column {
    pub key: String,
    pub label: String,
    pub unit: Option<String>,
    kind: String,
}

#[derive(Debug)]
pub struct Spec {
    chart: String,
    pub title: Option<String>,
    pub unit: Option<String>,
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Value>>,
    x: String,
    y: Vec<String>,
    series: Option<String>,
    value: Option<String>,
    stack: bool,
}

/// validateChartSpec.ts L35 `requireArray`：非空且不超上限。
fn require_array(value: Option<&Value>, max: usize) -> Check<&Vec<Value>> {
    match value {
        Some(Value::Array(items)) if items.is_empty() => Err(PLAIN),
        Some(Value::Array(items)) if items.len() > max => Err(PLAIN),
        Some(Value::Array(items)) => Ok(items),
        _ => Err(PLAIN),
    }
}

/// validateChartSpec.ts L43 `parseCell`。
fn parse_cell(value: &Value) -> Check<Value> {
    match value {
        Value::Null | Value::Number(_) => Ok(value.clone()),
        Value::String(text) => check_text(text, TEXT_MAX_CHARS).map(Value::String),
        _ => Err(PLAIN),
    }
}

/// validateChartSpec.ts L55 `parseColumn`；`kind` 为空表示没声明。
fn parse_column(value: &Value) -> Check<Column> {
    if let Value::String(_) = value {
        let key = require_text(Some(value), TEXT_MAX_CHARS)?;
        let label = key.clone();
        let (unit, kind) = (None, String::new());
        return Ok(Column {
            key,
            label,
            unit,
            kind,
        });
    }
    let raw = value.as_object().ok_or(PLAIN)?;
    reject_unknown_keys(raw, COLUMN_KEYS)?;
    let key = require_text(raw.get("key"), TEXT_MAX_CHARS)?;
    let label = optional_text(raw.get("label"), TEXT_MAX_CHARS)?.unwrap_or_else(|| key.clone());
    let unit = optional_text(raw.get("unit"), TEXT_MAX_CHARS)?;
    let kind = optional_text(raw.get("type"), TEXT_MAX_CHARS)?.unwrap_or_default();
    if !kind.is_empty() && !COLUMN_TYPES.contains(&kind.as_str()) {
        return Err(PLAIN);
    }
    let unit = unit.filter(|unit| !unit.is_empty());
    Ok(Column {
        key,
        label,
        unit,
        kind,
    })
}

/// validateChartSpec.ts L76 `parseRow`。
fn parse_row(value: &Value, keys: &[String]) -> Check<Vec<Value>> {
    match value {
        Value::Array(cells) if cells.len() != keys.len() => Err(PLAIN),
        Value::Array(cells) => cells.iter().map(parse_cell).collect(),
        Value::Object(row) => {
            reject_unknown_keys(row, keys)?;
            let cell = |key: &String| parse_cell(row_lookup(row, key)?.unwrap_or(&Value::Null));
            keys.iter().map(cell).collect()
        }
        _ => Err(PLAIN),
    }
}

/// validateChartSpec.ts L100 `parseColumnsAndRows`（含 L88 `inferType`、L93 `checkColumnType`）。
fn parse_columns_and_rows(raw: &Map<String, Value>) -> Check<(Vec<Column>, Vec<Vec<Value>>)> {
    let declared = require_array(raw.get("columns"), MAX_COLUMNS)?;
    let mut columns = declared
        .iter()
        .map(parse_column)
        .collect::<Check<Vec<_>>>()?;
    let keys: Vec<String> = columns.iter().map(|column| column.key.clone()).collect();
    if (1..keys.len()).any(|index| keys[..index].contains(&keys[index])) {
        return Err(PLAIN);
    }
    let rows = require_array(raw.get("rows"), MAX_ROWS)?;
    let rows = rows
        .iter()
        .map(|row| parse_row(row, &keys))
        .collect::<Check<Vec<_>>>()?;
    for (index, column) in columns.iter_mut().enumerate() {
        let numeric = rows
            .iter()
            .all(|row| !matches!(row[index], Value::String(_)));
        if column.kind.is_empty() {
            column.kind = if numeric { TYPE_NUMBER } else { TYPE_STRING }.to_owned();
        } else if column.kind == TYPE_NUMBER && !numeric {
            return Err(PLAIN);
        }
    }
    Ok((columns, rows))
}

fn column_of<'a>(columns: &'a [Column], key: &str) -> Check<&'a Column> {
    columns.iter().find(|column| column.key == key).ok_or(PLAIN)
}

fn require_numeric(columns: &[Column], key: &str) -> Check<()> {
    (column_of(columns, key)?.kind == TYPE_NUMBER)
        .then_some(())
        .ok_or(PLAIN)
}

/// `String(cell)`：null 为 "null"。
fn cell_string(cell: &Value) -> String {
    match cell {
        Value::Null => "null".to_owned(),
        _ => cell_text(cell),
    }
}

/// chartTable.ts `cellText`。
pub fn cell_text(cell: &Value) -> String {
    match cell {
        Value::Number(number) => js_number_text(number.as_f64().unwrap_or(f64::NAN)),
        Value::String(text) => text.clone(),
        _ => String::new(),
    }
}

/// validateChartSpec.ts L148 `checkEncoding`（含 L141 `seriesCount`）。
fn check_encoding(spec: &Spec) -> Check<()> {
    let (columns, y, chart) = (&spec.columns, spec.y.as_slice(), spec.chart.as_str());
    column_of(columns, &spec.x)?;
    let series_at = match &spec.series {
        Some(series) => Some(
            columns
                .iter()
                .position(|column| &column.key == series)
                .ok_or(PLAIN)?,
        ),
        None => None,
    };
    let pie_like = chart == "pie" || chart == "heatmap";
    if (pie_like || series_at.is_some()) && y.len() != 1 {
        return Err(PLAIN);
    }
    let bar_like = chart == "bar" || chart == "line";
    if (spec.stack && !bar_like) || (pie_like && series_at.is_some()) {
        return Err(PLAIN);
    }
    if chart == "heatmap" {
        let value = spec.value.as_deref().ok_or(PLAIN)?;
        column_of(columns, &y[0])?;
        require_numeric(columns, value)?;
    } else if spec.value.is_some() {
        return Err(PLAIN);
    } else {
        y.iter().try_for_each(|key| require_numeric(columns, key))?;
    }
    if chart == "scatter" {
        require_numeric(columns, &spec.x)?;
    }
    let count = match series_at {
        None => y.len(),
        Some(at) => {
            let mut seen: Vec<String> = Vec::new();
            for text in spec.rows.iter().map(|row| cell_string(&row[at])) {
                if !seen.contains(&text) {
                    seen.push(text);
                }
            }
            seen.len()
        }
    };
    let points = spec.rows.len() * if series_at.is_some() { 1 } else { y.len() };
    (count <= MAX_SERIES && points <= MAX_POINTS)
        .then_some(())
        .ok_or(PLAIN)
}

/// validateChartSpec.ts L178 `buildSpec`，失败顺序与 TS 一致（决定是否安全类）。
pub fn validate(input: &Value) -> Check<Spec> {
    let raw = input.as_object().ok_or(PLAIN)?;
    reject_unknown_keys(raw, SPEC_KEYS)?;
    if raw.get("v").and_then(Value::as_f64) != Some(CHART_SPEC_VERSION) {
        return Err(PLAIN);
    }
    let chart = require_text(raw.get("type"), TEXT_MAX_CHARS)?;
    if !CHART_TYPES.contains(&chart.as_str()) {
        return Err(PLAIN);
    }
    let stack = match raw.get("stack") {
        None => false,
        Some(Value::Bool(stack)) => *stack,
        Some(_) => return Err(PLAIN),
    };
    let (columns, rows) = parse_columns_and_rows(raw)?;
    let title = optional_text(raw.get("title"), TITLE_MAX_CHARS)?;
    let unit = optional_text(raw.get("unit"), TEXT_MAX_CHARS)?;
    let series = optional_text(raw.get("series"), TEXT_MAX_CHARS)?;
    let value = optional_text(raw.get("value"), TEXT_MAX_CHARS)?;
    let y_raw = raw.get("y").ok_or(PLAIN)?;
    let x = require_text(raw.get("x"), TEXT_MAX_CHARS)?;
    let wrapped = [y_raw.clone()];
    let y_list = match y_raw {
        Value::Array(items) => items.as_slice(),
        _ => wrapped.as_slice(),
    };
    if y_list.is_empty() || y_list.len() > MAX_SERIES {
        return Err(PLAIN);
    }
    let y = y_list
        .iter()
        .map(|item| require_text(Some(item), TEXT_MAX_CHARS))
        .collect::<Check<Vec<_>>>()?;
    let spec = Spec {
        chart,
        title,
        unit,
        columns,
        rows,
        x,
        y,
        series,
        value,
        stack,
    };
    check_encoding(&spec)?;
    Ok(spec)
}
