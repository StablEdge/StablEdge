"""Dependency keys of the Me build for ``app.api.dependencies.asr_identity``.

The Me app factory overrides each one through ``dependency_overrides``; the server
builders are not shipped (scripts/me_pack/build_release.py DEPENDENCY_KEY_MODULES).
"""


def get_asr_caller_identity() -> object:
    raise RuntimeError("get_asr_caller_identity is a dependency key in Me; the app factory overrides it")


def get_asr_principal() -> object:
    raise RuntimeError("get_asr_principal is a dependency key in Me; the app factory overrides it")
