from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.providers.base import BaseImageGenerationAdapter, BaseVisionAdapter


class ImageProviderAdapterRouter:
    """Routing table dedicated to the image capability domain.

    The image domain ships its own router rather than extending the text-
    domain ``ProviderAdapterRouter`` because the text router constructor is
    keyed on six text adapter dependencies and any extension would impact
    every existing text application service factory.

    Construction accepts pre-bound mappings; the calling factory decides
    which adapters to register (mock-only, mock + volcengine, etc.). The
    router does not own adapter lifecycles.
    """

    def __init__(
        self,
        image_adapters: dict[ProviderEnum, BaseImageGenerationAdapter] | None = None,
        vision_adapters: dict[ProviderEnum, BaseVisionAdapter] | None = None,
    ) -> None:
        """
        :param image_adapters: provider -> adapter for ``/v1/image/generations``.
        :param vision_adapters: provider -> adapter for ``/v1/image/vision``;
            empty until vision adapters exist.
        """
        self._image_adapters: dict[ProviderEnum, BaseImageGenerationAdapter] = (
            dict(image_adapters) if image_adapters else {}
        )
        self._vision_adapters: dict[ProviderEnum, BaseVisionAdapter] = (
            dict(vision_adapters) if vision_adapters else {}
        )

    def route_image(self, provider: ProviderEnum) -> BaseImageGenerationAdapter:
        """Resolve an image-generation adapter for the target provider.

        :raises ValidationException: when no image adapter is registered for
            ``provider`` (the application service surfaces this back to the
            client as a 400 validation error).
        """
        adapter = self._image_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported image provider: {provider.value}")
        return adapter

    def route_vision(self, provider: ProviderEnum) -> BaseVisionAdapter:
        """Resolve a vision adapter for the target provider.

        :raises ValidationException: when no vision adapter is registered for
            ``provider``. Always raises while no vision adapters are
            registered.
        """
        adapter = self._vision_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported vision provider: {provider.value}")
        return adapter

    def has_image_adapter(self, provider: ProviderEnum) -> bool:
        """Synchronous lookup helper for startup health checks."""
        return provider in self._image_adapters

    def registered_image_providers(self) -> frozenset[ProviderEnum]:
        """Return providers with image adapters; used for startup logging."""
        return frozenset(self._image_adapters.keys())
