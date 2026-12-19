# Bundled CPython 3.12

This directory holds a full, relocatable CPython 3.12 runtime that gets bundled
into the app so the agent's `shell_execute` works on clean machines (no system
Python).

It is the **Python half of the agent shell runtime**: `shell_execute` prepends
`resources/python` and `resources/python/Scripts` (Windows) / `resources/python/bin`
(macOS) to the child process `PATH` (see `src-tauri/src/runtime_bin.rs`), so the
agent runs `python`, `python -m pip install ...`, etc. against this bundled
interpreter — **without** touching the user's system PATH. There is no
app-managed virtual environment; the agent uses this interpreter directly (the
dedicated Python sandbox was removed in the 2026-06 shell-runtime migration).

The runtime binaries are **git-ignored** (see `.gitignore`); each build machine
provisions them locally with the steps below. Only this `README.md` is tracked.

## macOS (one-time per build machine)

Use a relocatable `python-build-standalone` distribution (what `uv` downloads).
Expected `install_only` layout:

```
resources/python/
├── bin/
│   ├── python3 -> python3.12   (symlink)
│   └── python3.12              (Mach-O executable)
├── include/
├── lib/
│   ├── libpython3.12.dylib
│   └── python3.12/             (stdlib + lib-dynload/*.so + site-packages/pip)
└── share/
```

1. Get a CPython 3.12 macos arm64 standalone build. Easiest via `uv`:
   ```sh
   uv python install 3.12
   # installs to ~/.local/share/uv/python/cpython-3.12.*-macos-aarch64-none/
   ```
   Or download directly from
   https://github.com/astral-sh/python-build-standalone/releases
   (pick the `aarch64-apple-darwin` `install_only` tarball).
2. Copy its `bin/ include/ lib/ share/` into this directory:
   ```sh
   SRC=~/.local/share/uv/python/cpython-3.12.13-macos-aarch64-none
   cp -R "$SRC"/{bin,include,lib,share} src-tauri/resources/python/
   ```
3. Sanity check: `src-tauri/resources/python/bin/python3 --version` → `3.12.x`,
   and `src-tauri/resources/python/bin/python3 -m pip --version` works (pip must
   be present for the agent to install packages at runtime via `shell_execute`).
4. Preinstall the Office / PDF libraries (same list as Windows step 4; required
   for release, `check:bundle:pre` fails without them):
   ```sh
   src-tauri/resources/python/bin/python3 -m pip install python-pptx python-docx openpyxl pypdf pdfplumber pypdfium2
   ```
5. Install the **macOS 12 compat pypdfium2** (protection checklist §40). The
   regular pypdfium2 (≥ 5.12) ships a `libpdfium.dylib` that needs macOS 13, but
   both mac packages support macOS 12. This step adds pypdfium2 5.11.0 under
   `lib/python3.12/stabledge-compat/macos12/` plus a startup hook
   (`site-packages/stabledge_compat.pth` → `_stabledge_compat.py`) that switches
   `import pypdfium2` to it **only on macOS < 13**; macOS 13+ keeps using the
   site-packages version. Run it from the repo root after step 4 (and again after
   re-provisioning the runtime; it is idempotent):
   ```sh
   python3 python/pdfium_compat_build.py provision-bundled-python \
     --python-dir src-tauri/resources/python --arch aarch64   # Intel: --arch x86_64
   ```
   `--arch` defaults to `STABLEDGE_MACOS_TARGET`, else the host. It must match
   the provisioned interpreter (the script checks with `lipo`). It downloads the
   wheel with `pip download` (honors your pip mirror) and verifies its sha256;
   offline machines can point `STABLEDGE_PDFIUM_COMPAT_WHEEL` at a pre-downloaded
   `pypdfium2-5.11.0-py3-none-macosx_12_0_<arm64|x86_64>.whl` (file or folder).
   On a same-arch machine it then runs the bundled interpreter twice and prints
   which pypdfium2 each branch loads; to re-check later:
   `python3 python/pdfium_compat_build.py verify-bundled-python --python-dir src-tauri/resources/python`.
   `check:bundle:pre` verifies the compat dir, version, dylib arch / minos and
   that `_stabledge_compat.py` is identical to `python/app/tools/pdfium_compat.py`
   (re-run this step when that file changes).
   For manual testing, `STABLEDGE_FORCE_MACOS12_COMPAT=1` forces the compat
   branch on any macOS version (off by default; test-only).

### Code signing (handled automatically by the release pipeline)

standalone CPython ships **ad-hoc** signed Mach-O binaries (`TeamIdentifier=not
set`), which notarization rejects. `scripts/release.mjs` re-signs every Mach-O
under this directory with the Developer ID + hardened runtime **before**
`tauri build` seals the `.app` (which is then packaged into the signed/notarized
`.pkg`) — see `signBundledMacosPython()` there. No manual signing needed; just
provision the runtime and run `npm run release`. This includes the compat
`stabledge-compat/macos12/pypdfium2_raw/libpdfium.dylib` from step 5 (every
`*.dylib` under this directory is signed).

## Windows (one-time per build machine)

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
   ├── Lib/
   ├── DLLs/
   └── Scripts/pip.exe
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

In development mode, if this directory is empty or missing the interpreter,
`shell_execute`'s PATH injection falls back to the system PATH `python` command
(`resource_check` only logs a `RESOURCE_BUNDLED_PYTHON_MISSING` warning). In a
formal packaged release this must be a real bundled interpreter and the warning
is escalated to fatal (P9).
