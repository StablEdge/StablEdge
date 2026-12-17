use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::*;

const GUI_BIN: &str = "gui-bin";
const NPM_DIR: &str = "npm-prefix";

fn path_var(dirs: &[&str]) -> OsString {
    std::env::join_paths(dirs.iter().map(PathBuf::from)).unwrap()
}

fn gui_seme() -> PathBuf {
    Path::new(GUI_BIN).join(format!("{CLI_NAME}.exe"))
}

fn npm_seme() -> PathBuf {
    Path::new(NPM_DIR).join(format!("{CLI_NAME}.CMD"))
}

fn runtime(version: &str, source: Source) -> Runtime {
    Runtime {
        path: PathBuf::from(format!("cache/{version}/stabledge-tui.exe")),
        version: version.to_owned(),
        source,
        updated_at: "2026-12-17T01:00:00Z".to_owned(),
    }
}

fn context(own: Own, on_path: Vec<PathBuf>) -> Context {
    Context {
        own,
        exe: if own == Own::Gui {
            gui_seme()
        } else {
            PathBuf::from("cache/0.4.7/stabledge-tui.exe")
        },
        app_version: "0.4.7".to_owned(),
        runtimes: vec![runtime("0.4.6", Source::Npm), runtime("0.4.7", Source::Zip)],
        gui: Some(GuiInstall {
            exe: PathBuf::from("D:/me/stabledge-me.exe"),
            version: Some("0.4.8".to_owned()),
        }),
        on_path,
    }
}

#[test]
fn path_lookup_follows_dirs_then_pathext_and_skips_repeats() {
    let files = [
        gui_seme(),
        npm_seme(),
        Path::new(NPM_DIR).join(format!("{CLI_NAME}.EXE")),
    ];
    let is_file = |path: &Path| files.iter().any(|file| file == path);
    let var = path_var(&[NPM_DIR, "", GUI_BIN, NPM_DIR, "elsewhere"]);
    let found = on_path(&var, ".CMD; .exe;;", CLI_NAME, is_file);
    assert_eq!(found, vec![npm_seme(), gui_seme()]);
    let exe_first = on_path(&var, ".EXE;.CMD", CLI_NAME, is_file);
    assert_eq!(
        exe_first[0],
        Path::new(NPM_DIR).join(format!("{CLI_NAME}.EXE"))
    );
    assert!(on_path(&var, "", CLI_NAME, is_file).is_empty());
}

#[test]
fn the_gui_seme_names_its_source_the_terminal_it_forwards_to_and_the_npm_one() {
    let lines = lines(&context(Own::Gui, vec![npm_seme(), gui_seme()]));
    assert_eq!(lines.len(), 3, "{lines:?}");
    assert!(
        lines[0].contains(&gui_seme().display().to_string()),
        "{lines:?}"
    );
    assert!(
        lines[1].contains("0.4.7"),
        "版本等于图形版的优先：{lines:?}"
    );
    assert!(
        lines[2].contains(&npm_seme().display().to_string()),
        "{lines:?}"
    );
    assert!(
        lines[2].contains("0.4.6"),
        "npm 那份的版本取登记文件：{lines:?}"
    );
    let first = t!(
        "tui:cli.versionOtherFirst",
        name = CLI_NAME,
        version = "0.4.6",
        path = npm_seme().display()
    );
    assert_eq!(lines[2], first, "npm 的排在前面");
}

#[test]
fn the_order_on_path_decides_which_sentence() {
    let later = lines(&context(Own::Gui, vec![gui_seme(), npm_seme()]));
    let expected = t!(
        "tui:cli.versionOther",
        name = CLI_NAME,
        version = "0.4.6",
        path = npm_seme().display()
    );
    assert_eq!(later.last(), Some(&expected));
    let npm_own = lines(&context(Own::Npm, vec![npm_seme(), gui_seme()]));
    assert_eq!(npm_own.len(), 2, "npm 版不说转交：{npm_own:?}");
    assert!(
        npm_own[1].contains("0.4.8"),
        "图形版的版本取卸载项：{npm_own:?}"
    );
    assert!(!npm_own[1].contains(&npm_seme().display().to_string()));
}

#[test]
fn zip_lists_every_seme_and_unknown_versions_say_so() {
    let mut zip = context(Own::Zip, vec![gui_seme(), npm_seme()]);
    zip.gui = None;
    zip.runtimes.clear();
    let lines = lines(&zip);
    assert_eq!(lines.len(), 3, "{lines:?}");
    let unknown = t("tui:cli.versionUnknown");
    assert!(
        lines[1].contains(&unknown) && lines[2].contains(&unknown),
        "{lines:?}"
    );
}

#[test]
fn no_terminal_installed_is_said_plainly() {
    let mut gui = context(Own::Gui, Vec::new());
    gui.runtimes.clear();
    assert_eq!(lines(&gui)[1], t("tui:cli.versionNoTerminal"));
}
