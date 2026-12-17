//! SVG 净化（方案 3.5 第 4 条）：手写的严格解析，只保留白名单元素和属性，丢掉 DOCTYPE、
//! 实体、注释、文本、`style`、`href`、`xlink:*`、`on*`、`<script>`、`<foreignObject>`、`<use>`、
//! `<image>` 等一切其他东西，再重新序列化。不引入 XML 库：输入 ≤ 64 KB，语法只认标签与属性。
//! 前端只把结果当图片用（`<img>` / `mask-image` 的 `blob:` 地址），即使漏网也不会执行。

use super::codes;
use super::constants::{MAX_SVG_DEPTH, MAX_SVG_ELEMENTS};
use super::error::{ThemeError, ThemeResult};

const ROOT: &str = "svg";
const SVG_NAMESPACE: &str = "http://www.w3.org/2000/svg";
const ELEMENTS: &[&str] = &[
    "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon",
];
const ATTRIBUTES: &[&str] = &[
    "d",
    "viewBox",
    "fill",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "fill-rule",
    "clip-rule",
    "transform",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "x",
    "y",
    "x1",
    "y1",
    "x2",
    "y2",
    "width",
    "height",
    "points",
    "opacity",
];
/// 属性值里出现这些片段就丢掉这个属性（引用、实体、脚本、样式注入）。
const FORBIDDEN_VALUE_PARTS: &[&str] = &[
    "&",
    "<",
    ">",
    "\\",
    "url(",
    ":",
    ";",
    "{",
    "}",
    "@",
    "/*",
    "expression",
];
const COMMENT_OPEN: &str = "<!--";
const COMMENT_CLOSE: &str = "-->";
const CDATA_OPEN: &str = "<![CDATA[";
const CDATA_CLOSE: &str = "]]>";
const DECL_OPEN: &str = "<!";
const PI_OPEN: &str = "<?";
const PI_CLOSE: &str = "?>";
const END_TAG_OPEN: &str = "</";
const SELF_CLOSE: &str = "/>";

fn invalid(reason: &str) -> ThemeError {
    ThemeError::new(codes::SVG_INVALID, format!("SVG 无法净化：{reason}"))
}

struct Frame {
    name: String,
    kept: bool,
}

struct Sanitizer<'a> {
    input: &'a str,
    pos: usize,
    out: String,
    stack: Vec<Frame>,
    elements: usize,
    root_done: bool,
}

/// 净化并重新序列化；结果总是以带命名空间的 `<svg>` 开头。
pub fn sanitize_svg(bytes: &[u8]) -> ThemeResult<Vec<u8>> {
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("不是 UTF-8"))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut sanitizer = Sanitizer {
        input: text,
        pos: 0,
        out: String::with_capacity(text.len()),
        stack: Vec::new(),
        elements: 0,
        root_done: false,
    };
    sanitizer.run()?;
    Ok(sanitizer.out.into_bytes())
}

impl<'a> Sanitizer<'a> {
    fn rest(&self) -> &'a str {
        &self.input[self.pos..]
    }

    fn skip_past(&mut self, close: &str) -> ThemeResult<()> {
        let found = self
            .rest()
            .find(close)
            .ok_or_else(|| invalid("标记没有闭合"))?;
        self.pos += found + close.len();
        Ok(())
    }

    /// `<!DOCTYPE ...>`：内部子集 `[...]` 里的 `>` 不算结束。
    fn skip_declaration(&mut self) -> ThemeResult<()> {
        let mut depth = 0i32;
        for (index, c) in self.rest().char_indices() {
            match c {
                '[' => depth += 1,
                ']' => depth -= 1,
                '>' if depth <= 0 => {
                    self.pos += index + 1;
                    return Ok(());
                }
                _ => {}
            }
        }
        Err(invalid("声明没有闭合"))
    }

    fn run(&mut self) -> ThemeResult<()> {
        while let Some(offset) = self.rest().find('<') {
            self.pos += offset;
            let rest = self.rest();
            if rest.starts_with(COMMENT_OPEN) {
                self.skip_past(COMMENT_CLOSE)?;
            } else if rest.starts_with(CDATA_OPEN) {
                self.skip_past(CDATA_CLOSE)?;
            } else if rest.starts_with(DECL_OPEN) {
                self.skip_declaration()?;
            } else if rest.starts_with(PI_OPEN) {
                self.skip_past(PI_CLOSE)?;
            } else if rest.starts_with(END_TAG_OPEN) {
                self.end_tag()?;
            } else {
                self.start_tag()?;
            }
        }
        if !self.root_done || !self.stack.is_empty() {
            return Err(invalid("缺少完整的 <svg> 根元素"));
        }
        Ok(())
    }

    fn read_name(&mut self) -> ThemeResult<String> {
        let rest = self.rest();
        let len = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-' | '.')))
            .unwrap_or(rest.len());
        if len == 0 {
            return Err(invalid("标签名为空"));
        }
        self.pos += len;
        Ok(rest[..len].to_string())
    }

    fn skip_whitespace(&mut self) {
        let rest = self.rest();
        let len = rest
            .find(|c: char| !c.is_whitespace())
            .unwrap_or(rest.len());
        self.pos += len;
    }

    fn end_tag(&mut self) -> ThemeResult<()> {
        self.pos += END_TAG_OPEN.len();
        let name = self.read_name()?;
        self.skip_whitespace();
        if !self.rest().starts_with('>') {
            return Err(invalid("结束标签不合法"));
        }
        self.pos += 1;
        let frame = self.stack.pop().ok_or_else(|| invalid("多余的结束标签"))?;
        if frame.name != name {
            return Err(invalid("标签没有正确嵌套"));
        }
        if frame.kept {
            self.out.push_str(&format!("</{name}>"));
        }
        if self.stack.is_empty() {
            self.root_done = true;
        }
        Ok(())
    }

    fn read_attribute(&mut self) -> ThemeResult<(String, String)> {
        let name = self.read_name()?;
        self.skip_whitespace();
        if !self.rest().starts_with('=') {
            return Err(invalid("属性缺少取值"));
        }
        self.pos += 1;
        self.skip_whitespace();
        let quote = self
            .rest()
            .chars()
            .next()
            .filter(|c| *c == '"' || *c == '\'')
            .ok_or_else(|| invalid("属性值要加引号"))?;
        self.pos += 1;
        let end = self
            .rest()
            .find(quote)
            .ok_or_else(|| invalid("属性值没有闭合"))?;
        let value = self.rest()[..end].to_string();
        self.pos += end + 1;
        Ok((name, value))
    }

    fn start_tag(&mut self) -> ThemeResult<()> {
        if self.root_done {
            return Err(invalid("根元素之后还有元素"));
        }
        self.pos += 1;
        let name = self.read_name()?;
        self.elements += 1;
        if self.elements > MAX_SVG_ELEMENTS || self.stack.len() >= MAX_SVG_DEPTH {
            return Err(invalid("元素太多或嵌套太深"));
        }
        let is_root = self.stack.is_empty();
        if is_root && name != ROOT {
            return Err(invalid("根元素不是 <svg>"));
        }
        let parent_kept = self.stack.last().is_none_or(|frame| frame.kept);
        let kept = parent_kept && ELEMENTS.contains(&name.as_str());
        let mut attributes = String::new();
        if is_root {
            attributes.push_str(&format!(" xmlns=\"{SVG_NAMESPACE}\""));
        }
        let self_closing = loop {
            self.skip_whitespace();
            let rest = self.rest();
            if rest.starts_with(SELF_CLOSE) {
                self.pos += SELF_CLOSE.len();
                break true;
            }
            if rest.starts_with('>') {
                self.pos += 1;
                break false;
            }
            if rest.is_empty() {
                return Err(invalid("开始标签没有闭合"));
            }
            let (attr, value) = self.read_attribute()?;
            if keep_attribute(&attr, &value) {
                attributes.push_str(&format!(" {attr}=\"{}\"", value.trim()));
            }
        };
        if kept {
            let close = if self_closing { SELF_CLOSE } else { ">" };
            self.out.push_str(&format!("<{name}{attributes}{close}"));
        }
        if self_closing {
            if is_root {
                self.root_done = true;
            }
        } else {
            self.stack.push(Frame { name, kept });
        }
        Ok(())
    }
}

fn keep_attribute(name: &str, value: &str) -> bool {
    if !ATTRIBUTES.contains(&name) {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    !value.contains(['"', '\''])
        && !FORBIDDEN_VALUE_PARTS
            .iter()
            .any(|part| lower.contains(part))
}

#[cfg(test)]
#[path = "svg_sanitize_tests.rs"]
mod tests;
