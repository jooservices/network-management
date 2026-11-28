# syntax=docker/dockerfile:1
FROM node:24-alpine AS web
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.27 AS build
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

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/netmgmt /netmgmt
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/netmgmt"]
