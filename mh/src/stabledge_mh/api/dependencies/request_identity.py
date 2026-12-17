"""Dependency keys of the Me build for ``app.api.dependencies.request_identity``.

The Me app factory overrides each one through ``dependency_overrides``; the server
builders are not shipped (scripts/me_pack/build_release.py DEPENDENCY_KEY_MODULES).
"""


def get_billing_identity() -> object:
    raise RuntimeError("get_billing_identity is a dependency key in Me; the app factory overrides it")


def get_request_principal() -> object:
    raise RuntimeError("get_request_principal is a dependency key in Me; the app factory overrides it")
