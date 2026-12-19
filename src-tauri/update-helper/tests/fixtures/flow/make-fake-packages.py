"""Make the two fake packages used by the update helper's flow tests.

Each is a file header (deb or rpm magic) followed by FILLER_BYTES filler bytes, filler byte i being
(i * FILLER_MUL + FILLER_ADD) % FILLER_MOD. They are not real packages: the flow tests answer the
package queries from a fake system, only the header is read for real.

Writes into the directory given as the only argument and refuses to overwrite.
"""
import pathlib
import sys

DEB_MAGIC = b"!<arch>\n"
RPM_MAGIC = bytes([0xED, 0xAB, 0xEE, 0xDB])
FILLER_BYTES = 512
FILLER_MUL = 17
FILLER_ADD = 3
FILLER_MOD = 256


def filler() -> bytes:
    return bytes((i * FILLER_MUL + FILLER_ADD) % FILLER_MOD for i in range(FILLER_BYTES))


def main() -> None:
    out = pathlib.Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    for name, magic in (("fake-deb.bin", DEB_MAGIC), ("fake-rpm.bin", RPM_MAGIC)):
        with open(out / name, "xb") as handle:
            handle.write(magic + filler())
        print(name, len(magic) + FILLER_BYTES)


main()
