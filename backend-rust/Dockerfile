FROM rust:1-bookworm AS builder

WORKDIR /app
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src && echo "fn main() {}" > src/main.rs && cargo build --release || true
COPY src ./src
COPY tests ./tests
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/target/release/tdrive-backend /usr/local/bin/tdrive-backend

ENV URL=0.0.0.0
ENV HTTP_PORT=3000
EXPOSE 3000

CMD ["tdrive-backend"]
