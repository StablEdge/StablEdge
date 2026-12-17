"""Dependency keys of the Me build for ``app.api.dependencies.image_runtime``.

The Me app factory overrides each one through ``dependency_overrides``; the server
builders are not shipped (scripts/me_pack/build_release.py DEPENDENCY_KEY_MODULES).
"""


def get_image_capability_application_service() -> object:
    raise RuntimeError("get_image_capability_application_service is a dependency key in Me; the app factory overrides it")


def get_image_catalog_application_service() -> object:
    raise RuntimeError("get_image_catalog_application_service is a dependency key in Me; the app factory overrides it")


def get_image_model_registry_service() -> object:
    raise RuntimeError("get_image_model_registry_service is a dependency key in Me; the app factory overrides it")
