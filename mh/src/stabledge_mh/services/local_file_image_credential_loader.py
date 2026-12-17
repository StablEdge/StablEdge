"""Local-file credential loader for the image domain (transitional).

Wraps the 4-line-per-entry credential file format used by
``azure_openai_backend/scripts/lib/azure_image_credentials.py`` (the file
itself is gitignored). Each entry encodes one Azure OpenAI image
deployment::

    1.<label>
    <location>
    https://<resource>.openai.azure.com/openai/deployments/<deployment>/images/generations?api-version=2025-04-01-preview
    <token>

The loader parses the file into ``ProviderCredential`` instances ordered
by file appearance (the first entry has ``priority=0`` and is preferred
during failover). The credential ``base_url`` retains the
``/openai/deployments/<deployment>/...`` path so that the Azure adapter
can derive the deployment name from the URL without requiring callers
to specify it on the request body.

The 4-line format is **only a transitional shape**: the SQL
convergence will move credentials into the ``provider_api_key`` table
and this loader will become legacy. The format invariant is fixed.
"""

from __future__ import annotations

import re
from pathlib import Path

from stabledge_mh.config.constants import IMAGE_API_KEY_ID_PATTERN
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.provider_credential import ProviderCredential

_LABEL_RE = re.compile(r"^\d+\.")


class LocalFileImageCredentialLoaderError(ValueError):
    """Raised when the credential file cannot be parsed safely."""


def load_azure_openai_credentials_from_file(path: Path) -> list[ProviderCredential]:
    """Parse the 4-line-per-entry credentials file into credentials.

    :param path: filesystem path to the credentials file.
    :return: ``ProviderCredential`` instances in priority order
        (``priority=0`` first); empty list when the file is empty after
        stripping whitespace.
    :raises LocalFileImageCredentialLoaderError: when the file cannot be
        read, when individual entries are malformed (missing url / token
        on a labelled block), or when no entry can be parsed at all.
    """
    if not path.is_file():
        raise LocalFileImageCredentialLoaderError(
            f"azure_openai image credential file not found: {path}"
        )
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise LocalFileImageCredentialLoaderError(
            f"unable to read azure_openai image credential file {path}: {exc}"
        ) from exc

    lines = [line.strip() for line in raw.splitlines()]
    if not any(lines):
        return []

    credentials: list[ProviderCredential] = []
    label_indices = [i for i, line in enumerate(lines) if _LABEL_RE.match(line)]
    if not label_indices:
        raise LocalFileImageCredentialLoaderError(
            f"azure_openai image credential file {path} has no labelled entries; "
            f"the 4-line format requires each block to start with '<n>.<label>'"
        )

    for offset, start in enumerate(label_indices):
        if start + 4 > len(lines):
            raise LocalFileImageCredentialLoaderError(
                f"azure_openai image credential file {path} ended in the middle of "
                f"an entry starting at line {start + 1}; expected 4 lines "
                f"(label / location / url / token)"
            )
        label_line = lines[start]
        location = lines[start + 1]
        url = lines[start + 2]
        token = lines[start + 3]
        label = label_line.split(".", 1)[1].strip() or f"entry-{offset + 1}"
        if not url.startswith("http"):
            raise LocalFileImageCredentialLoaderError(
                f"azure_openai image credential file {path} entry '{label}' has "
                f"invalid url line; expected an https URL, got {url[:40]!r}"
            )
        if not token:
            raise LocalFileImageCredentialLoaderError(
                f"azure_openai image credential file {path} entry '{label}' is "
                f"missing the token line"
            )
        credentials.append(
            ProviderCredential(
                provider=ProviderEnum.AZURE_OPENAI,
                api_key=token,
                priority=offset,
                key_id=IMAGE_API_KEY_ID_PATTERN.format(
                    provider=ProviderEnum.AZURE_OPENAI.value, index=offset
                ),
                base_url=url,
                extra_config={
                    "credential_kind": "azure_openai_local_file",
                    "label": label,
                    "location": location,
                },
            )
        )
    return credentials
