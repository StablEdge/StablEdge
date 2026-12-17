use super::*;
use crate::theme::token_spec::find_token;

fn spec(name: &str) -> &'static UserThemeTokenSpec {
    find_token(name).expect("placeholder whitelist entry")
}

#[test]
fn colors_accept_the_closed_syntax_and_reject_the_rest() {
    let fg = spec("--fg");
    for ok in [
        "#123",
        "#11223344",
        "rgb(10, 20, 30)",
        "rgba(10, 20, 30, 0.5)",
        "hsl(210deg 40% 50%)",
        "transparent",
        "var(--surface)",
        "color-mix(in srgb, var(--fg) 40%, #fff)",
    ] {
        assert!(parse_token_value(fg, ok).is_ok(), "{ok}");
    }
    for bad in [
        "red",
        "url(x.png)",
        "expression(alert(1))",
        "#12",
        "rgb(1,2)",
        "color-mix(in oklch, #000, #fff)",
        "var(fg)",
        "",
        "#fff\u{0}",
    ] {
        assert!(parse_token_value(fg, bad).is_err(), "{bad}");
    }
    assert_eq!(
        parse_token_value(fg, "var(--surface)")
            .unwrap()
            .references(),
        vec!["--surface".to_string()]
    );
}

#[test]
fn lengths_numbers_and_percents_respect_units_and_ranges() {
    let radius = spec("--radius-sm");
    assert_eq!(
        parse_token_value(radius, "8px").unwrap(),
        ParsedValue::Scalar(8.0)
    );
    for bad in ["8", "8em", "-1px", "33px", "calc(1px + 2px)"] {
        assert!(parse_token_value(radius, bad).is_err(), "{bad}");
    }
    let density = spec("--density");
    assert!(parse_token_value(density, "1.1").is_ok());
    assert!(parse_token_value(density, "1.5").is_err());
    let mix = spec("--pane-chrome-mix");
    assert!(parse_token_value(mix, "90%").is_ok());
    assert!(parse_token_value(mix, "90").is_err());
    assert!(parse_token_value(mix, "40%").is_err());
}

#[test]
fn shadows_are_limited_in_layers_and_lengths() {
    let shadow = spec("--shadow-lg");
    assert_eq!(
        parse_token_value(shadow, "none").unwrap(),
        ParsedValue::Shadow(Vec::new())
    );
    let refs =
        parse_token_value(shadow, "0 4px 12px rgba(0,0,0,0.2), inset 0 1px var(--fg)").unwrap();
    assert_eq!(refs.references(), vec!["--fg".to_string()]);
    for bad in [
        "0 4px",
        "0 4px 12px 1px 2px #000",
        "0 100px #000",
        "0 1px 200px #000",
        "0 1px 1em #000",
        "0 1px #000, 0 1px #000, 0 1px #000, 0 1px #000",
    ] {
        assert!(parse_token_value(shadow, bad).is_err(), "{bad}");
    }
}

#[test]
fn values_are_bounded_in_length() {
    let fg = spec("--fg");
    let long = format!("#{}", "f".repeat(MAX_TOKEN_VALUE_CHARS + 1));
    assert!(parse_token_value(fg, &long).is_err());
}
