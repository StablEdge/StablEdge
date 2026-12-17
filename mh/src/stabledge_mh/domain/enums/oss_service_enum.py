"""Canonical service identifier for OSS multi-bucket isolation.

``OssServiceEnum`` is the single source of truth for the ``service``
field on every entry in ``config/oss_buckets.yaml`` and the key passed
to the storage composition root (``get_object_storage``). Wiring
each application domain (image generation, user files, …) to a
distinct enum value prevents accidental cross-domain writes: the
composition root slices the bucket catalog by ``service`` before
handing the storage out, so a bug in the image domain cannot land an
image inside a user-files bucket.

Relation to the rest of the OSS stack:

* The YAML loader maps the raw string in ``buckets[].service`` to a
  member of this enum (unknown values fail-fast at startup, the
  loader logs the offending bucket name).
* The Failover decorator and the circuit breaker are unaware of the
  service value: they consume the already-sliced bucket list and
  treat every bucket inside as interchangeable per ``role`` /
  ``weight`` rules.
* The runtime composition root keeps one ``FailoverObjectStorage``
  per enum member so service-level configuration changes (e.g.
  rotating credentials for ``IMAGE_GENERATION``) do not invalidate
  other services' caches.

Not the place for:

* Provider routing decisions — that's :class:`ProviderEnum`.
* Capability routing decisions — that's :class:`RouteCapabilityEnum`.
* HTTP path / SDK shape — services are coarser than routes.
"""

from __future__ import annotations

from enum import Enum


class OssServiceEnum(str, Enum):
    """Closed set of OSS-consuming service identifiers.

    Adding a value here is one of the three (and only three) steps
    required to onboard a new service to the OSS multi-bucket path.
    The other two are:

    1. Add at least one ``buckets[]`` entry with the new ``service``
       value in the ConfigMap / image-baked YAML.
    2. Call the storage composition root's ``get_object_storage``
       with the new enum member from the consuming application
       service's composition root.

    No changes to the loader, validators, circuit breaker, or
    failover decorator are needed. The plan's ``extensibility-dryrun``
    test asserts this contract.
    """

    IMAGE_GENERATION = "image_generation"
    VIDEO_GENERATION = "video_generation"
    USER_FILES = "user_files"


__all__ = ["OssServiceEnum"]
