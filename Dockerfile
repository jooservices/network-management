# syntax=docker/dockerfile:1
FROM node:24-alpine AS web
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.27 AS build
# libcap2-bin gives setcap: the non-root process sends ICMP echo with a file capability instead of running as root.
RUN apt-get update && apt-get install -y --no-install-recommends libcap2-bin && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /src/web/dist ./internal/webui/dist
ARG VERSION=0.0.0-dev
ARG COMMIT=dev
ARG BUILT=1970-01-01T00:00:00Z
# GO_TAGS is empty for every normal image; `make image-testfail` sets it to testfail (JOONETM-304).
ARG GO_TAGS=""
RUN CGO_ENABLED=0 go build -trimpath -tags "${GO_TAGS}" -ldflags "-s -w \
  -X github.com/jooservices/network-management/internal/version.Version=${VERSION} \
  -X github.com/jooservices/network-management/internal/version.Commit=${COMMIT} \
  -X github.com/jooservices/network-management/internal/version.Built=${BUILT}" \
  -o /out/netmgmt ./cmd/netmgmt
# cap_net_raw+ep lets the non-root user open a raw ICMP socket when the container runs with cap_add: [NET_RAW]; the final stage copies
# the file with its extended attributes, so the capability stays (checked in CI by `diag icmp`). The container must keep NET_RAW:
# Linux refuses to start a program whose file capability is not in the container's set (docs/ops/install.md).
RUN setcap cap_net_raw+ep /out/netmgmt

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/netmgmt /netmgmt
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/netmgmt"]
