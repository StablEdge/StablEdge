//! `scroll` 动作：agent 浏览器与用户标签共用的参数、页面脚本和结果文案。
//!
//! 参数：`direction`（up / down / left / right / top / bottom）、`amount`（像素，缺省约一屏）、
//! `selector`。只给 `selector` 时把元素滚到视口中央；给了 `direction` 时滚动容器：有 `selector`
//! 滚该元素，没有就滚页面；页面本身不能往该方向滚时改滚页面里最大的可滚动区域。
//!
//! 脚本只读写滚动位置，返回结构化结果（不抛错），两种后端据此区分「元素没找到」和「执行失败」：
//! 用户标签走 CDP `Runtime.evaluate`（标签隐藏时照常执行），agent 浏览器包成 `{ ok, value }` 信封。

use super::service::{self, SharedState};
use super::{dom, AgentBrowserError};
use serde::Deserialize;
use serde_json::Value;

/// `amount` 的上限（像素）。
pub const SCROLL_AMOUNT_MAX: u32 = 100_000;

/// 滚动方向。`top` / `bottom` 直接滚到顶 / 底，忽略 `amount`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollDirection {
    Up,
    Down,
    Left,
    Right,
    Top,
    Bottom,
}

impl ScrollDirection {
    pub fn parse(raw: &str) -> Result<Self, AgentBrowserError> {
        Ok(match raw.trim() {
            "up" => Self::Up,
            "down" => Self::Down,
            "left" => Self::Left,
            "right" => Self::Right,
            "top" => Self::Top,
            "bottom" => Self::Bottom,
            other => {
                return Err(AgentBrowserError::Validation(format!(
                    "scroll 的 direction 只能是 up / down / left / right / top / bottom，收到 `{other}`"
                )))
            }
        })
    }

    pub fn wire(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Left => "left",
            Self::Right => "right",
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }
}

/// 一次滚动的参数（已校验）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScrollSpec<'a> {
    pub direction: Option<ScrollDirection>,
    pub amount: Option<u32>,
    pub selector: Option<&'a str>,
}

impl<'a> ScrollSpec<'a> {
    /// 校验请求参数：至少要有 `direction` 或 `selector`；`amount` 只能跟 `direction` 一起给。
    pub fn new(
        direction: Option<&str>,
        amount: Option<u32>,
        selector: Option<&'a str>,
    ) -> Result<Self, AgentBrowserError> {
        let direction = direction
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(ScrollDirection::parse)
            .transpose()?;
        let selector = selector.map(str::trim).filter(|s| !s.is_empty());
        let invalid = |m: &str| Err(AgentBrowserError::Validation(m.to_string()));
        if direction.is_none() && selector.is_none() {
            return invalid("scroll 需要 direction（滚动页面或容器）或 selector（把元素滚进视口）");
        }
        if let Some(n) = amount {
            if direction.is_none() {
                return invalid("scroll 的 amount 要和 direction 一起给");
            }
            if n == 0 || n > SCROLL_AMOUNT_MAX {
                return invalid("scroll 的 amount 是像素数，取 1..=100000");
            }
        }
        Ok(Self {
            direction,
            amount,
            selector,
        })
    }
}

fn js_literal(value: Option<&str>) -> String {
    value.map_or_else(
        || "null".to_string(),
        |v| serde_json::to_string(v).unwrap_or_else(|_| "null".to_string()),
    )
}

/// 滚动脚本（表达式，求值结果是结构化对象，见 [`ScrollOutcome`]）。
pub fn scroll_script(spec: &ScrollSpec<'_>) -> String {
    let sel = js_literal(spec.selector);
    let dir = js_literal(spec.direction.map(ScrollDirection::wire));
    let amount = spec
        .amount
        .map_or_else(|| "null".to_string(), |n| n.to_string());
    format!(
        r#"(() => {{
  const sel = {sel}, dir = {dir}, amount = {amount};
  const page = document.scrollingElement || document.documentElement;
  const el = sel === null ? null : document.querySelector(sel);
  if (sel !== null && !el) return {{ found: false }};
  const r = (n) => Math.round(n);
  const range = (b) => [Math.max(0, r(b.scrollWidth - b.clientWidth)), Math.max(0, r(b.scrollHeight - b.clientHeight))];
  if (dir === null) {{
    const a = el.getBoundingClientRect();
    el.scrollIntoView({{ block: "center", inline: "nearest", behavior: "instant" }});
    const b = el.getBoundingClientRect();
    const [mx, my] = range(page);
    return {{ found: true, container: "into_view", moved: a.top !== b.top || a.left !== b.left,
      x: r(page.scrollLeft), y: r(page.scrollTop), max_x: mx, max_y: my }};
  }}
  const vertical = dir !== "left" && dir !== "right";
  const can = (b) => vertical ? b.scrollHeight - b.clientHeight > 1 : b.scrollWidth - b.clientWidth > 1;
  let box = el || page, kind = el ? "element" : "page";
  if (!el && !can(page)) {{
    let area = 0;
    for (const c of document.querySelectorAll("*")) {{
      if (c === page || !can(c)) continue;
      const s = getComputedStyle(c), o = vertical ? s.overflowY : s.overflowX;
      if (o !== "auto" && o !== "scroll" && o !== "overlay") continue;
      const size = c.clientWidth * c.clientHeight;
      if (size > area) {{ area = size; box = c; kind = "inner"; }}
    }}
  }}
  const isPage = box === page;
  const view = vertical ? (isPage ? window.innerHeight : box.clientHeight) : (isPage ? window.innerWidth : box.clientWidth);
  const step = amount !== null ? amount : Math.max(40, r((view || 600) * 0.85));
  const x0 = box.scrollLeft, y0 = box.scrollTop;
  let x = x0, y = y0;
  if (dir === "down") y += step; else if (dir === "up") y -= step;
  else if (dir === "right") x += step; else if (dir === "left") x -= step;
  else if (dir === "top") y = 0; else y = box.scrollHeight;
  box.scrollTo({{ left: x, top: y, behavior: "instant" }});
  const [mx, my] = range(box);
  return {{ found: true, container: kind, moved: box.scrollLeft !== x0 || box.scrollTop !== y0,
    x: r(box.scrollLeft), y: r(box.scrollTop), max_x: mx, max_y: my }};
}})()"#
    )
}

/// agent 浏览器用：把 [`scroll_script`] 的结果包成 `{ ok, value | error }` 信封。
pub fn envelope_script(spec: &ScrollSpec<'_>) -> String {
    format!(
        r#"(() => {{
  try {{ return {{ ok: true, value: JSON.stringify({}) }}; }}
  catch (e) {{ return {{ ok: false, error: (e && e.message) ? e.message : String(e) }}; }}
}})()"#,
        scroll_script(spec)
    )
}

/// 脚本结果。`container`：`page` 页面、`inner` 页面里最大的可滚动区域、`element` 选择器元素、
/// `into_view` 把元素滚进视口（位置取页面）。
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
#[serde(default)]
pub struct ScrollOutcome {
    pub found: bool,
    pub moved: bool,
    pub container: String,
    pub x: i64,
    pub y: i64,
    pub max_x: i64,
    pub max_y: i64,
}

impl ScrollOutcome {
    pub fn from_value(value: &Value) -> Self {
        serde_json::from_value(value.clone()).unwrap_or_default()
    }

    /// 元素没找到时用 `missing` 构造错误（两种后端的错误码不同），否则给出位置说明。
    pub fn into_result(
        self,
        spec: &ScrollSpec<'_>,
        missing: impl FnOnce(&str) -> AgentBrowserError,
    ) -> Result<String, AgentBrowserError> {
        if !self.found {
            return Err(missing(spec.selector.unwrap_or_default()));
        }
        Ok(self.summary())
    }

    /// 给模型的位置说明（不含页面内容）。
    pub fn summary(&self) -> String {
        let position = format!(
            "x={}, y={}（最大 x={}, y={}）",
            self.x, self.y, self.max_x, self.max_y
        );
        if self.container == "into_view" {
            let what = if self.moved {
                "已把元素滚到视口中央"
            } else {
                "元素已在视口内，没有滚动"
            };
            return format!("{what}；页面位置 {position}");
        }
        let label = match self.container.as_str() {
            "inner" => "页面内最大的可滚动区域",
            "element" => "元素",
            _ => "页面",
        };
        let mut text = format!("{label}已滚到 {position}");
        if !self.moved {
            text.push_str("；位置没有变化（已到边界，或该区域不能往这个方向滚）");
            if self.container == "page" && self.max_x == 0 && self.max_y == 0 {
                text.push_str("。页面本身不能滚动，内容可能在内部容器里，可用 selector 指定容器");
            }
        }
        text
    }
}

/// agent 浏览器上的 `scroll`：解析标签 → 求值 → 返回位置说明。
pub async fn scroll_agent_tab(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
    spec: ScrollSpec<'_>,
) -> Result<String, AgentBrowserError> {
    let tab = service::resolve_target(state, thread_id, tab_id).await?;
    let raw = service::backend_of(state)
        .await
        .evaluate(thread_id, &tab, envelope_script(&spec))
        .await?;
    let value: Value = serde_json::from_str(&dom::parse_envelope(&raw)?)
        .map_err(|_| AgentBrowserError::Internal("Unexpected scroll result".to_string()))?;
    ScrollOutcome::from_value(&value).into_result(&spec, |selector| {
        AgentBrowserError::Validation(format!(
            "页面上没有匹配 `{selector}` 的元素，请先 text / screenshot 确认页面"
        ))
    })
}

#[cfg(test)]
mod tests;
