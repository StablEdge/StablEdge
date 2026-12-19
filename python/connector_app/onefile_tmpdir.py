"""Undo the host's ``TMPDIR`` override before anything else runs (Linux only).

On Linux the host starts the agent sidecar and the channel connector -- both PyInstaller
one-file builds -- with ``TMPDIR`` pointing at a private directory under the local app dir,
so the bootloader unpacks there instead of ``/tmp`` (periodic ``/tmp`` cleaners used to delete
the files of running processes). That value is meant for the bootloader alone: terminals,
skill scripts and MCP servers started from here must see the user's own ``TMPDIR``. The host
therefore relays the original value in ``STABLEDGE_TMPDIR_RESTORE`` (``set:<value>``, or
``unset`` when there was none) and both entry points call :func:`restore_tmpdir` first. The
other half is ``src-tauri/src/sidecar/unpack_tmp.rs``; names and values must match.

The module lives in ``connector_app`` and uses only the standard library: the connector must
not import ``app`` (``app/test_build_requirements.py`` treats every other top-level import as a
third-party dependency), so the sidecar imports it from here instead.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Mapping, MutableMapping

ENV_TMPDIR = "TMPDIR"
ENV_TMPDIR_RESTORE = "STABLEDGE_TMPDIR_RESTORE"
RESTORE_UNSET = "unset"
RESTORE_SET_PREFIX = "set:"

_LINUX_PLATFORM_PREFIX = "linux"
_TEMPFILE_MODULE = "tempfile"
#: ``tempfile`` caches the directory it picked on first use in this module attribute.
_TEMPDIR_ATTRIBUTE = "tempdir"


def restore_tmpdir(
    environ: MutableMapping[str, str] | None = None,
    modules: Mapping[str, object] | None = None,
    platform: str = sys.platform,
) -> bool:
    """Restore ``TMPDIR`` from the host's relay and remove the relay variable.

    Args:
        environ: Environment to fix; defaults to ``os.environ`` (so child processes inherit it).
        modules: Loaded modules to look for a cached ``tempfile.tempdir``; defaults to ``sys.modules``.
        platform: ``sys.platform`` value; the host only relays on Linux.

    Returns:
        True when a relay was found and applied. Off Linux, or without the relay (dev runs,
        an older host, or the host fell back to the system temp directory), nothing changes.

    Any relay value other than ``set:<value>`` -- ``unset`` or something unexpected -- removes
    ``TMPDIR``: the host's override must never leak into processes started from here.
    """
    if not platform.startswith(_LINUX_PLATFORM_PREFIX):
        return False
    env = os.environ if environ is None else environ
    relayed = env.pop(ENV_TMPDIR_RESTORE, None)
    if relayed is None:
        return False
    overridden = env.get(ENV_TMPDIR)
    if relayed.startswith(RESTORE_SET_PREFIX):
        env[ENV_TMPDIR] = relayed[len(RESTORE_SET_PREFIX) :]
    else:
        env.pop(ENV_TMPDIR, None)
    _forget_cached_tempdir(sys.modules if modules is None else modules, overridden)
    return True


def _forget_cached_tempdir(modules: Mapping[str, object], overridden: str | None) -> None:
    """Drop ``tempfile``'s cached directory if something already picked the override."""
    tempfile_module = modules.get(_TEMPFILE_MODULE)
    if tempfile_module is None or not overridden:
        return
    cached = getattr(tempfile_module, _TEMPDIR_ATTRIBUTE, None)
    if isinstance(cached, str) and os.path.abspath(cached) == os.path.abspath(overridden):
        setattr(tempfile_module, _TEMPDIR_ATTRIBUTE, None)
