# Bundled CPython 3.12

This directory should contain a full CPython 3.12 installation for Windows.

It is the **Python half of the agent shell runtime**: `shell_execute` prepends
`resources/python` and `resources/python/Scripts` to the child process `PATH`
(see `src-tauri/src/runtime_bin.rs`), so the agent runs `python`, `python -m pip
install ...`, etc. against this bundled interpreter — **without** touching the
user's system PATH. There is no app-managed virtual environment; the agent uses
this interpreter directly (the dedicated Python sandbox was removed in the
2026-06 shell-runtime migration).

## Setup (one-time)

1. Download the **full** Python 3.12 Windows installer (the last release with a
   binary installer is 3.12.10; 3.12.11+ are source-only). The embeddable zip
   will NOT work — the agent needs a working `pip`, which the embeddable
   package does not ship.
2. Install to a temporary location with pip included, e.g.:
   ```
   python-3.12.10-amd64.exe /quiet InstallAllUsers=0 TargetDir=D:\py312bundle ^
     Include_launcher=0 Include_test=0 Include_doc=0 Include_pip=1 ^
     Include_tcltk=0 PrependPath=0 Shortcuts=0
   ```
3. Copy the entire installation directory contents here:
   ```
   resources/python/
   ├── python.exe
   ├── python312.dll
   ├── pythonw.exe
   ├── Lib/
   ├── DLLs/
   ├── Scripts/
   │   └── pip.exe
   └── ...
   ```
4. Preinstall the Office libraries the agent uses to read/write pptx/docx/xlsx,
   plus the PDF libraries the built-in pdf skill scripts import
   (required for release; `check:bundle:pre` fails without them):
   ```
   resources\python\python.exe -m pip install python-pptx python-docx openpyxl pypdf pdfplumber pypdfium2
   ```
   Verify with `npm run check:python-office-libs` (imports `pptx`, `docx`,
   `openpyxl`, `pypdf`, `pdfplumber`, `pypdfium2` with the bundled interpreter).
5. The Tauri build will bundle this into the installer automatically.

> Do NOT add a `pythonXXX._pth` file here. That file forces "isolated mode"
> (embeddable layout) and breaks `site` / `pip` for a full install. The agent
> installs packages at runtime via `python -m pip install ...` through
> `shell_execute`, so `pip` must be present in `Scripts/`.

## Development Mode

In development mode, if this directory is empty or missing `python.exe`,
`shell_execute`'s PATH injection falls back to the system PATH `python` command
(`resource_check` only logs a `RESOURCE_BUNDLED_PYTHON_MISSING` warning). In a
formal packaged release this must be a real bundled interpreter and the warning
is escalated to fatal (P9).
