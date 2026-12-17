use std::path::PathBuf;

pub(super) fn external_skill_locations(home: &std::path::Path) -> Vec<(PathBuf, &'static str)> {
    [
        (".claude", "external_claude"),
        (".agents", "external_agents"),
        (".agent", "external_agent"),
        (".cursor", "external_cursor"),
    ]
    .into_iter()
    .map(|(directory, location_type)| (home.join(directory).join("skills"), location_type))
    .collect()
}
