FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . ./
RUN CGO_ENABLED=0 go build -trimpath -o /out/worker ./cmd/worker
RUN CGO_ENABLED=0 go build -trimpath -o /out/storage-init ./cmd/storage-init

FROM alpine:3.23
COPY --from=build /out/worker /usr/local/bin/worker
COPY --from=build /out/storage-init /usr/local/bin/storage-init
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/worker"]
