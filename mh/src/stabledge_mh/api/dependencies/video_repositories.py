"""Dependency keys of the Me build for ``app.api.dependencies.video_repositories``.

The Me app factory overrides each one through ``dependency_overrides``; the server
builders are not shipped (scripts/me_pack/build_release.py DEPENDENCY_KEY_MODULES).
"""


def get_video_multimedia_model_repository() -> object:
    raise RuntimeError("get_video_multimedia_model_repository is a dependency key in Me; the app factory overrides it")
