# stabledge-mh

The model core of StablEdge Me: an in-process component that calls model
providers (text, image, video, speech) behind one interface and records the
usage of every call.

This tree is exported from the StablEdge source repository.
`EXPORT-MANIFEST.json` names the source commit and the sha256 of every file.

## License

Functional Source License, Version 1.1, ALv2 Future License (FSL-1.1-ALv2),
see `LICENSE`. Each version becomes available under the Apache License 2.0 on
the second anniversary of its release. Third-party packages: see `NOTICE`.

## Install (Python 3.12)

    pip install --require-hashes -r requirements/<platform>.lock.txt
    pip install --no-deps .

`<platform>` is one of `win_amd64`, `manylinux-x86_64`, `macos-arm64`,
`macos-x86_64`; all pin the same versions.

## Build a wheel

    pip wheel --no-deps .

The public release ships source, not a separate wheel. The pinned build
backend runs in reproducible mode. See `EXPORT-MANIFEST.json` for the
reference wheel name and SHA-256.

## Contact

support@stabledge.com
