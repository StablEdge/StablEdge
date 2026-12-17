//! 外部程序内置清单：可执行文件探测位置与命令行约定（见 `external_editor`）。

/// 编辑器命令行的"打开到某行"写法。
#[derive(Clone, Copy)]
pub(super) enum GotoStyle {
    /// VS Code 系：`--goto path:line`。
    VsCode,
    /// JetBrains 系：`--line N path`。
    JetBrains,
    /// Sublime Text：`path:line`。
    Sublime,
    /// Notepad++：`-nN path`。
    NotepadPlusPlus,
    /// 不支持定位行（办公软件）：只传路径。
    Plain,
    /// WPS 一体化入口：`/prometheus /wps|/et|/wpp path`，按扩展名选组件。
    Wps,
}

pub(super) const WORD_EXTS: &[&str] = &["doc", "docx", "docm", "dot", "dotx", "rtf", "odt"];
pub(super) const EXCEL_EXTS: &[&str] = &["xls", "xlsx", "xlsm", "xlsb", "csv", "ods"];
pub(super) const POWERPOINT_EXTS: &[&str] = &["ppt", "pptx", "pptm", "pps", "ppsx", "odp"];
pub(super) const WPS_EXTS: &[&str] = &[
    "doc", "docx", "docm", "dot", "dotx", "rtf", "odt", "wps", "xls", "xlsx", "xlsm", "xlsb",
    "csv", "ods", "et", "ppt", "pptx", "pptm", "pps", "ppsx", "odp", "dps",
];
/// Arduino 草图（2.x `.ino`，早期 Processing 风格 `.pde`）。
pub(super) const ARDUINO_EXTS: &[&str] = &["ino", "pde"];

#[derive(Clone, Copy)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) struct VersionedDir {
    pub(super) root: &'static str,
    pub(super) prefix: &'static str,
    pub(super) exe: &'static str,
}

pub(super) const fn jetbrains(prefix: &'static str, exe: &'static str) -> Option<VersionedDir> {
    Some(VersionedDir {
        root: "JetBrains",
        prefix,
        exe,
    })
}

pub(super) struct EditorSpec {
    pub(super) id: &'static str,
    pub(super) name: &'static str,
    pub(super) style: GotoStyle,
    /// 适用扩展名（小写、不带点）；空表示代码编辑器，适用于任意文本文件。
    pub(super) extensions: &'static [&'static str],
    /// PATH 上的命令名（不含扩展名；Windows 下按 PATHEXT 补全）。
    pub(super) path_commands: &'static [&'static str],
    /// 相对 `%LOCALAPPDATA%` 的候选可执行文件。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(super) local_app_data: &'static [&'static str],
    /// 相对 `%ProgramFiles%` 的候选可执行文件。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(super) program_files: &'static [&'static str],
    /// 版本化安装目录：`<LOCALAPPDATA|ProgramFiles>\<root>\<prefix*>\<exe>`，多版本取最新。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(super) versioned_dir: Option<VersionedDir>,
    /// macOS `.app` 包内的可执行文件（相对 `/Applications`）。
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(super) mac_bundle: &'static [&'static str],
}

pub(super) const EDITORS: &[EditorSpec] = &[
    EditorSpec {
        id: "vscode",
        name: "VS Code",
        style: GotoStyle::VsCode,
        extensions: &[],
        path_commands: &["code"],
        local_app_data: &[r"Programs\Microsoft VS Code\Code.exe"],
        program_files: &[r"Microsoft VS Code\Code.exe"],
        versioned_dir: None,
        mac_bundle: &["Visual Studio Code.app/Contents/Resources/app/bin/code"],
    },
    EditorSpec {
        id: "cursor",
        name: "Cursor",
        style: GotoStyle::VsCode,
        extensions: &[],
        path_commands: &["cursor"],
        local_app_data: &[r"Programs\cursor\Cursor.exe"],
        program_files: &[r"Cursor\Cursor.exe"],
        versioned_dir: None,
        mac_bundle: &["Cursor.app/Contents/Resources/app/bin/cursor"],
    },
    EditorSpec {
        id: "windsurf",
        name: "Windsurf",
        style: GotoStyle::VsCode,
        extensions: &[],
        path_commands: &["windsurf"],
        local_app_data: &[r"Programs\Windsurf\Windsurf.exe"],
        program_files: &[],
        versioned_dir: None,
        mac_bundle: &["Windsurf.app/Contents/Resources/app/bin/windsurf"],
    },
    EditorSpec {
        id: "trae",
        name: "Trae",
        style: GotoStyle::VsCode,
        extensions: &[],
        path_commands: &["trae"],
        local_app_data: &[r"Programs\Trae\Trae.exe", r"Programs\Trae CN\Trae CN.exe"],
        program_files: &[],
        versioned_dir: None,
        mac_bundle: &["Trae.app/Contents/Resources/app/bin/trae"],
    },
    EditorSpec {
        id: "vscode-insiders",
        name: "VS Code Insiders",
        style: GotoStyle::VsCode,
        extensions: &[],
        path_commands: &["code-insiders"],
        local_app_data: &[r"Programs\Microsoft VS Code Insiders\Code - Insiders.exe"],
        program_files: &[r"Microsoft VS Code Insiders\Code - Insiders.exe"],
        versioned_dir: None,
        mac_bundle: &["Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders"],
    },
    EditorSpec {
        id: "vscodium",
        name: "VSCodium",
        style: GotoStyle::VsCode,
        extensions: &[],
        path_commands: &["codium"],
        local_app_data: &[r"Programs\VSCodium\VSCodium.exe"],
        program_files: &[r"VSCodium\VSCodium.exe"],
        versioned_dir: None,
        mac_bundle: &["VSCodium.app/Contents/Resources/app/bin/codium"],
    },
    EditorSpec {
        id: "pycharm",
        name: "PyCharm",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["pycharm64", "pycharm"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\pycharm.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("PyCharm", r"bin\pycharm64.exe"),
        mac_bundle: &[
            "PyCharm.app/Contents/MacOS/pycharm",
            "PyCharm CE.app/Contents/MacOS/pycharm",
        ],
    },
    EditorSpec {
        id: "idea",
        name: "IntelliJ IDEA",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["idea64", "idea"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\idea.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("IntelliJ IDEA", r"bin\idea64.exe"),
        mac_bundle: &[
            "IntelliJ IDEA.app/Contents/MacOS/idea",
            "IntelliJ IDEA CE.app/Contents/MacOS/idea",
        ],
    },
    EditorSpec {
        id: "webstorm",
        name: "WebStorm",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["webstorm64", "webstorm"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\webstorm.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("WebStorm", r"bin\webstorm64.exe"),
        mac_bundle: &["WebStorm.app/Contents/MacOS/webstorm"],
    },
    EditorSpec {
        id: "clion",
        name: "CLion",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["clion64", "clion"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\clion.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("CLion", r"bin\clion64.exe"),
        mac_bundle: &["CLion.app/Contents/MacOS/clion"],
    },
    EditorSpec {
        id: "goland",
        name: "GoLand",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["goland64", "goland"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\goland.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("GoLand", r"bin\goland64.exe"),
        mac_bundle: &["GoLand.app/Contents/MacOS/goland"],
    },
    EditorSpec {
        id: "rider",
        name: "Rider",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["rider64", "rider"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\rider.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("JetBrains Rider", r"bin\rider64.exe"),
        mac_bundle: &["Rider.app/Contents/MacOS/rider"],
    },
    EditorSpec {
        id: "phpstorm",
        name: "PhpStorm",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["phpstorm64", "phpstorm"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\phpstorm.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("PhpStorm", r"bin\phpstorm64.exe"),
        mac_bundle: &["PhpStorm.app/Contents/MacOS/phpstorm"],
    },
    EditorSpec {
        id: "rustrover",
        name: "RustRover",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["rustrover64", "rustrover"],
        local_app_data: &[r"JetBrains\Toolbox\scripts\rustrover.cmd"],
        program_files: &[],
        versioned_dir: jetbrains("RustRover", r"bin\rustrover64.exe"),
        mac_bundle: &["RustRover.app/Contents/MacOS/rustrover"],
    },
    EditorSpec {
        id: "android-studio",
        name: "Android Studio",
        style: GotoStyle::JetBrains,
        extensions: &[],
        path_commands: &["studio64", "studio"],
        local_app_data: &[
            r"Programs\Android Studio\bin\studio64.exe",
            r"JetBrains\Toolbox\scripts\studio.cmd",
        ],
        program_files: &[r"Android\Android Studio\bin\studio64.exe"],
        versioned_dir: None,
        mac_bundle: &["Android Studio.app/Contents/MacOS/studio"],
    },
    EditorSpec {
        id: "sublime",
        name: "Sublime Text",
        style: GotoStyle::Sublime,
        extensions: &[],
        path_commands: &["subl"],
        local_app_data: &[],
        program_files: &[
            r"Sublime Text\sublime_text.exe",
            r"Sublime Text 3\sublime_text.exe",
        ],
        versioned_dir: None,
        mac_bundle: &["Sublime Text.app/Contents/SharedSupport/bin/subl"],
    },
    EditorSpec {
        id: "zed",
        name: "Zed",
        style: GotoStyle::Sublime,
        extensions: &[],
        path_commands: &["zed"],
        local_app_data: &[r"Programs\Zed\Zed.exe"],
        program_files: &[],
        versioned_dir: None,
        mac_bundle: &["Zed.app/Contents/MacOS/cli"],
    },
    EditorSpec {
        id: "notepadpp",
        name: "Notepad++",
        style: GotoStyle::NotepadPlusPlus,
        extensions: &[],
        path_commands: &["notepad++"],
        local_app_data: &[],
        program_files: &[r"Notepad++\notepad++.exe"],
        versioned_dir: None,
        mac_bundle: &[],
    },
    // Arduino IDE 只认草图文件；1.x 与 2.x 安装位置不同，都探测。
    EditorSpec {
        id: "arduino",
        name: "Arduino IDE",
        style: GotoStyle::Plain,
        extensions: ARDUINO_EXTS,
        path_commands: &["arduino-ide", "arduino"],
        local_app_data: &[r"Programs\Arduino IDE\Arduino IDE.exe"],
        program_files: &[r"Arduino IDE\Arduino IDE.exe", r"Arduino\arduino.exe"],
        versioned_dir: None,
        mac_bundle: &[
            "Arduino IDE.app/Contents/MacOS/Arduino IDE",
            "Arduino.app/Contents/MacOS/Arduino",
        ],
    },
    EditorSpec {
        id: "wps",
        name: "WPS Office",
        style: GotoStyle::Wps,
        extensions: WPS_EXTS,
        path_commands: &[],
        local_app_data: &[],
        program_files: &[
            r"Kingsoft\WPS Office\office6\wps.exe",
            r"Kingsoft\office6\wps.exe",
        ],
        // 与注册表 KWPS.Document.12 等打开命令一致：`<ver>\office6\wps.exe /prometheus /wps "%1"`。
        versioned_dir: Some(VersionedDir {
            root: r"Kingsoft\WPS Office",
            prefix: "",
            exe: r"office6\wps.exe",
        }),
        mac_bundle: &["wpsoffice.app/Contents/MacOS/wpsoffice"],
    },
    EditorSpec {
        id: "msword",
        name: "Microsoft Word",
        style: GotoStyle::Plain,
        extensions: WORD_EXTS,
        path_commands: &[],
        local_app_data: &[],
        program_files: &[
            r"Microsoft Office\root\Office16\WINWORD.EXE",
            r"Microsoft Office\Office16\WINWORD.EXE",
        ],
        versioned_dir: None,
        mac_bundle: &["Microsoft Word.app/Contents/MacOS/Microsoft Word"],
    },
    EditorSpec {
        id: "msexcel",
        name: "Microsoft Excel",
        style: GotoStyle::Plain,
        extensions: EXCEL_EXTS,
        path_commands: &[],
        local_app_data: &[],
        program_files: &[
            r"Microsoft Office\root\Office16\EXCEL.EXE",
            r"Microsoft Office\Office16\EXCEL.EXE",
        ],
        versioned_dir: None,
        mac_bundle: &["Microsoft Excel.app/Contents/MacOS/Microsoft Excel"],
    },
    EditorSpec {
        id: "mspowerpoint",
        name: "Microsoft PowerPoint",
        style: GotoStyle::Plain,
        extensions: POWERPOINT_EXTS,
        path_commands: &[],
        local_app_data: &[],
        program_files: &[
            r"Microsoft Office\root\Office16\POWERPNT.EXE",
            r"Microsoft Office\Office16\POWERPNT.EXE",
        ],
        versioned_dir: None,
        mac_bundle: &["Microsoft PowerPoint.app/Contents/MacOS/Microsoft PowerPoint"],
    },
];
