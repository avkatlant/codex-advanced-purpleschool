FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
WORKDIR /app
COPY package.json *.mjs ./
USER node
CMD ["node", "--max-old-space-size=96", "loader.mjs"]

FROM runtime AS test
USER root
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY test ./test
USER node

FROM runtime AS production
