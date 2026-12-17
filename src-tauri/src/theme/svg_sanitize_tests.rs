use super::*;

fn clean(input: &str) -> String {
    String::from_utf8(sanitize_svg(input.as_bytes()).unwrap()).unwrap()
}

#[test]
fn keeps_shapes_and_whitelisted_attributes() {
    let out = clean(
        r#"<?xml version="1.0"?><!-- c --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="none"><path d="M0 0h24v24H0z" stroke-width="2"/></g></svg>"#,
    );
    assert_eq!(
        out,
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="none"><path d="M0 0h24v24H0z" stroke-width="2"/></g></svg>"#
    );
}

#[test]
fn drops_scripts_handlers_links_styles_and_foreign_content() {
    let out = clean(
        r##"<!DOCTYPE svg [<!ENTITY x "boom">]><svg onload="alert(1)" style="fill:red"><script>alert(1)</script><foreignObject><div>x</div></foreignObject><use href="#a" xlink:href="#a"/><image href="a.png"/><rect fill="url(#g)" width="4" height="4"/><circle r="2" transform="expression(1)"/>&x;</svg>"##,
    );
    for banned in [
        "script",
        "onload",
        "style",
        "foreignObject",
        "div",
        "use",
        "image",
        "href",
        "url(",
        "expression",
        "boom",
        "&",
    ] {
        assert!(!out.contains(banned), "{banned} survived: {out}");
    }
    assert!(out.contains(r#"<rect width="4" height="4"/>"#));
    assert!(out.contains(r#"<circle r="2"/>"#));
}

#[test]
fn rejects_malformed_or_non_svg_documents() {
    for bad in [
        "<html></html>",
        "<svg><g></svg>",
        "<svg>",
        "<svg></svg><svg></svg>",
        "<svg width=4></svg>",
        "<svg width=\"4></svg>",
        "plain text",
    ] {
        assert_eq!(
            sanitize_svg(bad.as_bytes()).unwrap_err().code,
            codes::SVG_INVALID,
            "{bad}"
        );
    }
    assert!(sanitize_svg(&[0xff, 0xfe]).is_err());
}

#[test]
fn depth_and_element_count_are_bounded() {
    let deep = format!(
        "<svg>{}{}</svg>",
        "<g>".repeat(MAX_SVG_DEPTH),
        "</g>".repeat(MAX_SVG_DEPTH)
    );
    assert!(sanitize_svg(deep.as_bytes()).is_err());
    let many = format!(
        "<svg>{}</svg>",
        "<path d=\"M0 0\"/>".repeat(MAX_SVG_ELEMENTS)
    );
    assert!(sanitize_svg(many.as_bytes()).is_err());
}
