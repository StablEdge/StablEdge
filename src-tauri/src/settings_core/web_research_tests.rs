use super::*;

fn prefs(enabled: bool, engine: &str) -> WebResearchPrefs {
    WebResearchPrefs {
        enabled,
        engine: engine.to_owned(),
        schema_version: PREFS_SCHEMA_VERSION,
    }
}

#[test]
fn merge_reports_only_fields_that_changed() {
    let current = prefs(true, SUPPORTED_ENGINES[0]);
    let same = WebResearchPatch {
        enabled: Some(true),
        engine: Some(SUPPORTED_ENGINES[0].to_owned()),
    };
    assert_eq!(
        merge(&current, &same).map(|(_, changed)| changed),
        Ok(Vec::new())
    );

    let switch = WebResearchPatch {
        engine: Some(SUPPORTED_ENGINES[1].to_owned()),
        ..WebResearchPatch::default()
    };
    let (next, changed) =
        merge(&current, &switch).unwrap_or_else(|_| (current.clone(), Vec::new()));
    assert_eq!(changed, vec![fields::ENGINE]);
    assert_eq!(next.engine, SUPPORTED_ENGINES[1]);
    assert!(next.enabled);
}

#[test]
fn merge_rejects_unknown_engines_and_pins_the_schema_version() {
    let current = WebResearchPrefs {
        schema_version: 0,
        ..prefs(false, SUPPORTED_ENGINES[0])
    };
    let bad = WebResearchPatch {
        engine: Some("bing_html".to_owned()),
        ..WebResearchPatch::default()
    };
    assert_eq!(
        merge(&current, &bad).map(|_| ()),
        Err(WebResearchError::Invalid {
            field: fields::ENGINE,
            detail: DETAIL_UNKNOWN_ENGINE,
        })
    );
    let on = WebResearchPatch {
        enabled: Some(true),
        ..WebResearchPatch::default()
    };
    let merged = merge(&current, &on).map(|(next, changed)| (next.schema_version, changed));
    assert_eq!(merged, Ok((PREFS_SCHEMA_VERSION, vec![fields::ENABLED])));
}

#[test]
fn read_falls_back_to_defaults_without_a_file() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("tempdir: {e}"));
    assert_eq!(read(dir.path()), WebResearchPrefs::default());
}
