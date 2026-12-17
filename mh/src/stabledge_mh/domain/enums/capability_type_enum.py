# Model capability type classification.
#
# This enum is **code-layer only**: it is *not* bound to the
# ``model_config.capability_type`` CHECK constraint (still ``CHECK IN ('text')``
# in the live DB). The InMemoryImageModelRegistry reads its members to validate
# that a model id resolved from settings.image_models_inline is appropriate for
# the requested route (``image`` vs ``vision``). The CHECK evolution itself is
# left to a later SQL convergence.
from enum import Enum


class CapabilityTypeEnum(str, Enum):
    """Model capability buckets used by the image domain registry.

    The image domain only exercises ``IMAGE`` and ``VISION``; ``TEXT`` is kept
    for forward-compatible alignment with the ``model_config.capability_type``
    column. Future ``VIDEO`` / ``AUDIO`` buckets will be added when
    their feature domains land.
    """

    TEXT = "text"
    IMAGE = "image"
    VISION = "vision"
