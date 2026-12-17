FROM python:3.12-alpine AS builder
RUN pip install --no-cache-dir --target=/deps numpy pandas

FROM scratch
COPY --from=builder /usr/local/bin/python3 /usr/local/bin/python3
COPY --from=builder /usr/local/lib/python3.12 /usr/local/lib/python3.12
COPY --from=builder /deps /usr/local/lib/python3.12/site-packages
USER 65534
ENTRYPOINT ["python3"]
