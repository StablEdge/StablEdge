"""Local audio persistence for ASR tasks (upload save + URL download).

Migrated from ``funasr_api1.py`` (``save_upload_file`` /
``download_audio_from_url`` / ``validate_audio_suffix`` / ``suffix_from_url``
/ ``build_upload_path``). Size limit and suffix rules are unchanged; the URL
download uses ``httpx`` async streaming instead of blocking ``requests`` so
the gateway event loop is not stalled. A failed write (over the size limit, broken stream, disk error)
removes its partial file. Each file name is claimed with an exclusive create,
so two saves (also from another gateway process sharing ``upload_dir``) never
share a path, and chunk writes run in a worker thread to keep the event loop
free. Durations are read with ``tinytag`` for every allowed format.
The sha256 of the content is
taken in the same thread hop as each chunk write and returned with the path
(:class:`AsrSavedAudio`), so the result-reuse key never reads the file again.

Hardening:

* ``audio_url``: http(s) only, and the host of the URL and of every
  redirect (followed hop by hop here) must resolve to public addresses only;
  loopback, private, link-local, shared (``100.64.0.0/10``), reserved and
  multicast addresses are refused. The whole download is limited to
  ``ASR_AUDIO_DOWNLOAD_TOTAL_TIMEOUT_SECONDS`` and every failure returns a
  fixed text, never the exception detail.
* Pinned connections (R22 / R28): each hop is sent to the addresses it was
  checked with, so the client never resolves the host a second time (DNS
  rebinding). ``Host`` and the TLS server name stay the original host, so
  virtual hosting and certificate verification are unchanged. Every hop has
  its own client (a connection is never reused for another host name), and
  the environment is ignored (``trust_env=False``: no proxy variables, no
  ``SSL_CERT_FILE`` / ``SSL_CERT_DIR``, no ``.netrc``).
* Content: a download must declare an audio media type (or none);
  uploads and downloads must start with the header of an allowed format
  (HEIF / AVIF images sharing the MP4 ``ftyp`` header are refused), and a
  file whose header names another allowed format is renamed to its suffix.
* Retention: the task service deletes a task's file through
  :meth:`discard` when the task ends, or right away when no task row could be
  recorded; :meth:`sweep_stale`
  removes ``asr_*`` files left behind longer than
  ``ASR_STALE_AUDIO_MAX_AGE_SECONDS``.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import os
import socket
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Sequence
from dataclasses import dataclass
from pathlib import Path

import httpx
from tinytag import TinyTag, TinyTagException

from stabledge_mh.config.asr_constants import (
    ASR_ALLOWED_AUDIO_SUFFIXES,
    ASR_AUDIO_CHUNK_SIZE_BYTES,
    ASR_AUDIO_CONTENT_TYPE_REJECTED_MESSAGE,
    ASR_AUDIO_CONTENT_UNRECOGNIZED_MESSAGE,
    ASR_AUDIO_DOWNLOAD_EXTRA_MEDIA_TYPES,
    ASR_AUDIO_DOWNLOAD_FAILED_MESSAGE,
    ASR_AUDIO_DOWNLOAD_MAX_REDIRECTS,
    ASR_AUDIO_DOWNLOAD_MEDIA_PREFIX,
    ASR_AUDIO_DOWNLOAD_TIMEOUT_MESSAGE,
    ASR_AUDIO_DOWNLOAD_TIMEOUT_SECONDS,
    ASR_AUDIO_DOWNLOAD_TOTAL_TIMEOUT_SECONDS,
    ASR_AUDIO_TOO_LARGE_MESSAGE,
    ASR_AUDIO_TOO_MANY_REDIRECTS_MESSAGE,
    ASR_AUDIO_URL_BLOCKED_MESSAGE,
    ASR_AUDIO_URL_SCHEMES,
    ASR_CONTENT_TYPE_SUFFIXES,
    ASR_DEFAULT_AUDIO_SUFFIX,
    ASR_ID_MAX_ATTEMPTS,
    ASR_MAX_AUDIO_SIZE_BYTES,
    ASR_RANDOM_ID_CHARS,
    ASR_RANDOM_ID_LENGTH,
    ASR_TASK_LOGGER,
    ASR_UPLOAD_FILE_PREFIX,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.asr_task import AsrAudioUpload
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.utils.ip_address_util import ip_is_dangerous
from stabledge_mh.utils.uuid_util import new_timestamped_id

logger = get_logger(ASR_TASK_LOGGER)

_HTTP_OK = 200
_HTTP_BAD_REQUEST = 400
_HTTP_PAYLOAD_TOO_LARGE = 413
# Names of saved files (``asr_<yymmdd>_<HHMMSS>_<random><suffix>``).
_UPLOAD_NAME_PREFIX = f"{ASR_UPLOAD_FILE_PREFIX}_"
# MPEG frame headers: 0xFF, then ADTS AAC continues with 4 more sync bits and
# layer ``00``; MPEG audio (MP3) with 3 more sync bits and a non-zero layer.
_FRAME_SYNC_BYTE = 0xFF
_ADTS_SYNC_MASK = 0xF6
_ADTS_SYNC_BITS = 0xF0
_MPEG_SYNC_BITS = 0xE0
_MPEG_LAYER_BITS = 0x06

AsrHostResolver = Callable[[str], Awaitable[Sequence[str]]]
"""Every address a host name resolves to; raises ``OSError`` when it does not."""


@dataclass(frozen=True, slots=True)
class _AudioFormat:
    """A container recognised from the file header.

    :param suffix: suffix a file of this format is given.
    :param suffixes: declared suffixes kept as they are (one family, e.g. Ogg).
    """

    suffix: str
    suffixes: frozenset[str]


@dataclass(frozen=True, slots=True)
class AsrSavedAudio:
    """A saved audio file and the hex sha256 of its content (result reuse)."""

    path: str
    sha256: str


@dataclass(frozen=True, slots=True)
class _WrittenAudio:
    """Outcome of one streamed write: total size, the first header bytes and
    the hex sha256 of everything written."""

    size: int
    head: bytes
    sha256: str


# Header parts ``(offset, magic)`` that must all match, and the format they
# mark. An ID3 tag precedes MP3 and ADTS AAC alike, so both suffixes are kept.
_AUDIO_SIGNATURES: tuple[tuple[tuple[tuple[int, bytes], ...], _AudioFormat], ...] = (
    (((0, b"RIFF"), (8, b"WAVE")), _AudioFormat(".wav", frozenset({".wav"}))),
    (((0, b"fLaC"),), _AudioFormat(".flac", frozenset({".flac"}))),
    (((0, b"OggS"),), _AudioFormat(".ogg", frozenset({".ogg", ".opus"}))),
    (((4, b"ftyp"),), _AudioFormat(".m4a", frozenset({".m4a"}))),
    (((0, b"ID3"),), _AudioFormat(".mp3", frozenset({".mp3", ".aac"}))),
)
_ADTS_AAC = _AudioFormat(".aac", frozenset({".aac"}))
_MPEG_AUDIO = _AudioFormat(".mp3", frozenset({".mp3"}))
# HEIF / AVIF still images use the same ``ftyp`` box as MP4 audio; their major
# brand (bytes 8-11) tells them apart, so they are refused as not audio.
_FTYP_BOX = slice(4, 8)
_FTYP_MAJOR_BRAND = slice(8, 12)
_IMAGE_FTYP_BRANDS: frozenset[bytes] = frozenset(
    {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs"}
    | {b"mif1", b"msf1", b"avif", b"avis"}
)
_SNIFF_BYTES = max(
    _FTYP_MAJOR_BRAND.stop,
    *(offset + len(magic) for parts, _ in _AUDIO_SIGNATURES for offset, magic in parts),
)


def _bad_request(message: str) -> ValidationException:
    return ValidationException(
        message=message, code=ErrorCodeEnum.VALIDATION_ERROR, status_code=_HTTP_BAD_REQUEST
    )


def _too_large() -> ValidationException:
    return ValidationException(
        message=ASR_AUDIO_TOO_LARGE_MESSAGE,
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=_HTTP_PAYLOAD_TOO_LARGE,
    )


def safe_remove(path: str | Path) -> None:
    """Delete ``path`` and ignore filesystem errors."""
    try:
        os.remove(path)
    except OSError:
        pass


def validate_audio_suffix(filename: str | None) -> str:
    """Return the lower-cased suffix (default ``.wav``) or raise HTTP 400."""
    suffix = Path(filename or "").suffix.lower() or ASR_DEFAULT_AUDIO_SUFFIX
    if suffix not in ASR_ALLOWED_AUDIO_SUFFIXES:
        allowed = ", ".join(sorted(ASR_ALLOWED_AUDIO_SUFFIXES))
        raise _bad_request(f"仅支持以下音频格式: {allowed}")
    return suffix


def _media_type(content_type: str | None) -> str:
    """``Content-Type`` without parameters, lower-cased; ``""`` when absent."""
    return (content_type or "").split(";", 1)[0].strip().lower()


def suffix_from_url(url: str, content_type: str | None) -> str:
    """Infer a suffix from the URL path, then from ``Content-Type``.

    Parameters such as ``; charset=binary`` are ignored when matching the
    media type.
    """
    parsed_suffix = Path(url.split("?")[0]).suffix.lower()
    if parsed_suffix:
        return parsed_suffix
    return ASR_CONTENT_TYPE_SUFFIXES.get(_media_type(content_type), ASR_DEFAULT_AUDIO_SUFFIX)


def _is_audio_response(content_type: str | None) -> bool:
    """``audio/*``, one of the extra types, or no type at all."""
    media_type = _media_type(content_type)
    return (
        not media_type
        or media_type.startswith(ASR_AUDIO_DOWNLOAD_MEDIA_PREFIX)
        or media_type in ASR_AUDIO_DOWNLOAD_EXTRA_MEDIA_TYPES
    )


def _frame_sync_format(head: bytes) -> _AudioFormat | None:
    """ADTS AAC or MPEG audio (MP3) starting right at a frame header."""
    if len(head) < 2 or head[0] != _FRAME_SYNC_BYTE:
        return None
    if head[1] & _ADTS_SYNC_MASK == _ADTS_SYNC_BITS:
        return _ADTS_AAC
    if head[1] & _MPEG_SYNC_BITS == _MPEG_SYNC_BITS and head[1] & _MPEG_LAYER_BITS:
        return _MPEG_AUDIO
    return None


def _sniff_audio_format(head: bytes) -> _AudioFormat | None:
    """The allowed format ``head`` (first bytes of a file) belongs to, if any."""
    if head[_FTYP_BOX] == b"ftyp" and head[_FTYP_MAJOR_BRAND] in _IMAGE_FTYP_BRANDS:
        return None
    for parts, audio_format in _AUDIO_SIGNATURES:
        if all(head[offset : offset + len(magic)] == magic for offset, magic in parts):
            return audio_format
    return _frame_sync_format(head)


def _is_public_address(address: str) -> bool:
    """Globally routable unicast only (SSRF guard).

    Reuses the shared address list of the image reference fetch
    (``ip_is_dangerous``, which also unwraps IPv4-mapped and 6to4 addresses)
    and adds ``is_global``, so shared address space such as the cloud
    metadata address ``100.100.100.200`` is refused as well.
    """
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return ip.is_global and not ip_is_dangerous(ip)


async def _resolve_host(host: str) -> list[str]:
    """Every address of ``host`` from the system resolver (off the event loop)."""
    infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def _pinned_request(client: httpx.AsyncClient, url: httpx.URL, address: str) -> httpx.Request:
    """GET ``url`` addressed to the checked ``address`` itself (R22).

    ``Host`` keeps the original host (and port), and the TLS server name
    (``sni_hostname``, used for https only) the original host name, so the
    certificate is still verified for that name.
    """
    return client.build_request(
        "GET",
        url.copy_with(host=address),
        headers={"Host": url.netloc.decode("ascii")},
        extensions={"sni_hostname": url.raw_host.decode("ascii")},
    )


async def _send_pinned(
    client: httpx.AsyncClient, url: httpx.URL, addresses: Sequence[str]
) -> httpx.Response:
    """Send ``url`` to the checked ``addresses`` in order (streamed response).

    Only a failed connection moves on to the next address; any response,
    whatever its status, is returned as it is.
    """
    *others, last = addresses
    for address in others:
        try:
            return await client.send(_pinned_request(client, url, address), stream=True)
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            logger.info(
                "asr audio download address unreachable host=%s address=%s error_type=%s",
                url.raw_host.decode("ascii"),
                address,
                type(exc).__name__,
            )
    return await client.send(_pinned_request(client, url, last), stream=True)


def _remove_if_older(entry: os.DirEntry[str], cutoff: float) -> bool:
    """Delete a regular file last modified before ``cutoff``; ``True`` if deleted."""
    try:
        if not entry.is_file(follow_symlinks=False):
            return False
        if entry.stat(follow_symlinks=False).st_mtime >= cutoff:
            return False
        os.remove(entry.path)
    except FileNotFoundError:  # removed meanwhile (another process sweeping)
        return False
    except OSError as exc:
        logger.warning(
            "asr stale audio removal failed path=%s error_type=%s",
            entry.path,
            type(exc).__name__,
        )
        return False
    return True


async def _iter_upload(upload: AsrAudioUpload) -> AsyncIterator[bytes]:
    while True:
        chunk = await upload.read(ASR_AUDIO_CHUNK_SIZE_BYTES)
        if not chunk:
            return
        yield chunk


def _write_and_hash(
    write: Callable[[bytes], object], update: Callable[[bytes], None], chunk: bytes
) -> None:
    """Write one chunk and add it to the digest (one worker-thread hop; hashlib
    releases the GIL for chunks of this size)."""
    write(chunk)
    update(chunk)


class AsrAudioStorage:
    """Save caller audio into ``upload_dir``; return its local path and content sha256."""

    def __init__(
        self,
        upload_dir: str | Path,
        *,
        max_bytes: int = ASR_MAX_AUDIO_SIZE_BYTES,
        transport: httpx.AsyncBaseTransport | None = None,
        resolver: AsrHostResolver = _resolve_host,
    ) -> None:
        """
        :param transport: HTTP transport of the downloads (tests inject a mock).
            The client of every hop closes it, so only a transport that
            tolerates repeated closing (``httpx.MockTransport``) fits.
        :param resolver: host name -> addresses for the SSRF check (tests inject one).
        """
        self._upload_dir = Path(upload_dir)
        self._max_bytes = max_bytes
        self._transport = transport
        self._resolver = resolver

    async def save_upload(self, upload: AsrAudioUpload) -> AsrSavedAudio:
        """Persist an uploaded file; 400 on bad suffix / empty / not audio, 413 when too large."""
        suffix = validate_audio_suffix(upload.filename)
        file_path = self._reserve_upload_path(suffix)
        try:
            written = await self._write_chunks(_iter_upload(upload), file_path)
        finally:
            await upload.close()
        path = self._settle(file_path, written, empty_message="上传的音频文件为空")
        return AsrSavedAudio(path=path, sha256=written.sha256)

    async def download(self, audio_url: str) -> AsrSavedAudio:
        """Download a public ``audio_url``; every failure is HTTP 400 with a fixed text."""
        try:
            async with asyncio.timeout(ASR_AUDIO_DOWNLOAD_TOTAL_TIMEOUT_SECONDS):
                return await self._download(audio_url)
        except TimeoutError as exc:  # the partial file is already removed
            raise _bad_request(ASR_AUDIO_DOWNLOAD_TIMEOUT_MESSAGE) from exc

    async def _download(self, audio_url: str) -> AsrSavedAudio:
        """Follow redirects by hand: check every hop, then send it to the checked addresses.

        A relative ``Location`` is joined to the hop's original URL
        (with its host name), never to the address the request was sent to.
        """
        try:
            url = httpx.URL(audio_url)
            for _ in range(ASR_AUDIO_DOWNLOAD_MAX_REDIRECTS + 1):
                addresses = await self._checked_addresses(url)
                async with self._hop_client() as client:
                    response = await _send_pinned(client, url, addresses)
                    try:
                        if not response.has_redirect_location:
                            return await self._save_response(audio_url, response)
                        url = url.join(response.headers["location"])
                    finally:
                        await response.aclose()
        except (httpx.HTTPError, httpx.InvalidURL) as exc:  # the text may carry the URL
            logger.warning("asr audio download failed error_type=%s", type(exc).__name__)
            raise _bad_request(ASR_AUDIO_DOWNLOAD_FAILED_MESSAGE) from exc
        raise _bad_request(ASR_AUDIO_TOO_MANY_REDIRECTS_MESSAGE)

    def _hop_client(self) -> httpx.AsyncClient:
        """A new client for one hop (R22 / R28).

        Connections are pooled by address, so a shared client could reuse a
        connection whose certificate was verified for another host name on
        the same address. Proxy variables are ignored: a proxy would resolve
        the host itself, bypassing the checked addresses. ``trust_env=False``
        also skips ``SSL_CERT_FILE`` / ``SSL_CERT_DIR`` (certificates are
        verified against the certifi bundle) and ``.netrc`` credentials.
        """
        return httpx.AsyncClient(
            timeout=httpx.Timeout(ASR_AUDIO_DOWNLOAD_TIMEOUT_SECONDS),
            follow_redirects=False,
            transport=self._transport,
            trust_env=False,
        )

    async def _checked_addresses(self, url: httpx.URL) -> tuple[str, ...]:
        """One hop: http(s), and every address of its host is public (SSRF guard).

        :return: the distinct addresses in resolver order; the hop is sent to
            them and nowhere else (R22).
        """
        if url.scheme not in ASR_AUDIO_URL_SCHEMES or not url.raw_host:
            raise _bad_request(ASR_AUDIO_URL_BLOCKED_MESSAGE)
        host = url.raw_host.decode("ascii")  # IDNA form, as the client connects to it
        addresses = tuple(dict.fromkeys(await self._addresses_of(host)))
        if not addresses or not all(_is_public_address(address) for address in addresses):
            logger.warning("asr audio url refused, non-public address host=%s", host)
            raise _bad_request(ASR_AUDIO_URL_BLOCKED_MESSAGE)
        return addresses

    async def _addresses_of(self, host: str) -> Sequence[str]:
        """An IP literal as it is, else the resolver's answer (failure -> 400)."""
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            return (host,)
        try:
            return await self._resolver(host)
        except OSError as exc:
            logger.warning("asr audio url host not resolved host=%s", host)
            raise _bad_request(ASR_AUDIO_DOWNLOAD_FAILED_MESSAGE) from exc

    async def _save_response(self, audio_url: str, response: httpx.Response) -> AsrSavedAudio:
        if response.status_code != _HTTP_OK:
            raise _bad_request(f"无法下载音频，HTTP {response.status_code}")
        content_type = response.headers.get("content-type")
        if not _is_audio_response(content_type):
            raise _bad_request(ASR_AUDIO_CONTENT_TYPE_REJECTED_MESSAGE)
        suffix = suffix_from_url(audio_url, content_type)
        suffix = validate_audio_suffix(f"download{suffix}")
        file_path = self._reserve_upload_path(suffix)
        chunks = response.aiter_bytes(ASR_AUDIO_CHUNK_SIZE_BYTES)
        written = await self._write_chunks(chunks, file_path)
        path = self._settle(file_path, written, empty_message="下载的音频为空")
        return AsrSavedAudio(path=path, sha256=written.sha256)

    def _settle(self, file_path: Path, written: _WrittenAudio, *, empty_message: str) -> str:
        """Reject an empty or non-audio file, else give it its real suffix.

        A rename only moves the file, so the digest of the write still holds.
        """
        if written.size == 0:
            safe_remove(file_path)
            raise _bad_request(empty_message)
        audio_format = _sniff_audio_format(written.head)
        if audio_format is None:
            safe_remove(file_path)
            allowed = ", ".join(sorted(ASR_ALLOWED_AUDIO_SUFFIXES))
            raise _bad_request(ASR_AUDIO_CONTENT_UNRECOGNIZED_MESSAGE.format(allowed=allowed))
        if file_path.suffix in audio_format.suffixes:
            return str(file_path)
        logger.info(
            "asr audio suffix corrected declared=%s detected=%s",
            file_path.suffix,
            audio_format.suffix,
        )
        return str(self._move_to_suffix(file_path, audio_format.suffix))

    def _move_to_suffix(self, file_path: Path, suffix: str) -> Path:
        """Move a saved file to a newly claimed name with ``suffix``."""
        try:
            target = self._reserve_upload_path(suffix)
        except BaseException:
            safe_remove(file_path)
            raise
        try:
            os.replace(file_path, target)
        except BaseException:
            safe_remove(file_path)
            safe_remove(target)
            raise
        return target

    @staticmethod
    def duration_seconds(path: str | Path) -> float | None:
        """Return the audio length in seconds, ``None`` when it cannot be read.

        Blocking (reads the file headers); call it from a worker thread.
        Unreadable, damaged or missing files yield ``None``; callers treat that
        as "unknown" and never reject audio for it.
        """
        try:
            duration = TinyTag.get(str(path), tags=False).duration
        except (TinyTagException, OSError, ValueError, EOFError):
            return None
        if duration is None or duration <= 0:
            return None
        return float(duration)

    @staticmethod
    def size_bytes(path: str | Path) -> int:
        """Size of a saved audio file (blocking; call it from a worker thread)."""
        return os.path.getsize(path)

    @staticmethod
    def sha256_hex(path: str | Path) -> str:
        """Hex sha256 of a saved audio file's content (result reuse).

        Submit no longer calls it: :meth:`save_upload` / :meth:`download`
        return the digest taken while writing (16.6); kept for checks of a
        saved file. Blocking (reads the whole file in chunks); call it from a
        worker thread.

        :raises OSError: the file cannot be read.
        """
        digest = hashlib.sha256()
        with open(path, "rb") as reader:
            while chunk := reader.read(ASR_AUDIO_CHUNK_SIZE_BYTES):
                digest.update(chunk)
        return digest.hexdigest()

    @staticmethod
    def discard(path: str | Path) -> None:
        """Best-effort delete of saved audio that no task row refers to.

        Blocking; call it from a worker thread. A failure is only logged, so
        it never replaces the exception the caller is about to re-raise.
        """
        try:
            os.remove(path)
        except FileNotFoundError:
            return
        except OSError as exc:
            logger.warning(
                "asr audio discard failed path=%s error_type=%s", path, type(exc).__name__
            )

    def sweep_stale(self, *, max_age_seconds: float, keep: Collection[str]) -> int:
        """Delete ``asr_*`` files of ``upload_dir`` untouched for ``max_age_seconds``.

        Blocking; call it from a worker thread. Files named like one of
        ``keep`` (audio of in-flight tasks) stay; a file that cannot be removed
        is logged and skipped.

        :return: number of files deleted.
        """
        kept_names = {Path(path).name for path in keep}
        cutoff = time.time() - max_age_seconds
        try:
            with os.scandir(self._upload_dir) as scan:
                entries = list(scan)
        except FileNotFoundError:  # nothing saved yet
            return 0
        candidates = [
            entry
            for entry in entries
            if entry.name.startswith(_UPLOAD_NAME_PREFIX) and entry.name not in kept_names
        ]
        return sum(_remove_if_older(entry, cutoff) for entry in candidates)

    async def _write_chunks(self, chunks: AsyncIterator[bytes], file_path: Path) -> _WrittenAudio:
        """Stream ``chunks`` into ``file_path`` and hash them on the way; any
        failure removes the partial file."""
        size = 0
        head = b""
        digest = hashlib.sha256()
        try:
            with open(file_path, "wb") as writer:
                async for chunk in chunks:
                    if not chunk:
                        continue
                    size += len(chunk)
                    if size > self._max_bytes:
                        raise _too_large()
                    if len(head) < _SNIFF_BYTES:
                        head += chunk[: _SNIFF_BYTES - len(head)]
                    await asyncio.to_thread(_write_and_hash, writer.write, digest.update, chunk)
        except BaseException:  # incl. cancellation on client disconnect or download timeout
            safe_remove(file_path)
            raise
        return _WrittenAudio(size=size, head=head, sha256=digest.hexdigest())

    def _reserve_upload_path(self, suffix: str) -> Path:
        """Create a new empty file exclusively; regenerate the name on a clash."""
        self._upload_dir.mkdir(parents=True, exist_ok=True)
        for _ in range(ASR_ID_MAX_ATTEMPTS):
            name = new_timestamped_id(
                ASR_UPLOAD_FILE_PREFIX,
                alphabet=ASR_RANDOM_ID_CHARS,
                random_length=ASR_RANDOM_ID_LENGTH,
            )
            file_path = self._upload_dir / f"{name}{suffix}"
            try:
                with open(file_path, "xb"):
                    pass
            except FileExistsError:
                continue
            return file_path
        raise RuntimeError("could not allocate a unique ASR upload file name")


__all__ = [
    "AsrAudioStorage",
    "AsrHostResolver",
    "AsrSavedAudio",
    "safe_remove",
    "suffix_from_url",
    "validate_audio_suffix",
]
