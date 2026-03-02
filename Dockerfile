FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive
ENV OLLAMA_MODEL=hf.co/MaziyarPanahi/Qwen2.5-1.5B-Instruct-GGUF:Q4_K_M

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    lsb-release \
    zstd \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://ollama.com/install.sh | sh

# Pre-pull model at build time.
RUN bash -lc 'ollama serve >/tmp/ollama-build.log 2>&1 & \
    pid=$!; \
    for i in $(seq 1 300); do \
      curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && break; \
      sleep 1; \
    done; \
    ollama pull "$OLLAMA_MODEL"; \
    kill $pid'

RUN apt-get update && apt-get install -y --no-install-recommends \
    netcat \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .

RUN chmod +x /app/docker-entrypoint.sh

EXPOSE 22 11434

HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
  CMD curl -f http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && \
      nc -z 127.0.0.1 22 || exit 1

ENTRYPOINT ["/app/docker-entrypoint.sh"]
