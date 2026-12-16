FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS dependencies
WORKDIR /app
RUN npm install --global pnpm@11.10.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json *.mjs ./
RUN mkdir -p /run/readlater /run/browser && chown node:node /run/readlater /run/browser
USER node
CMD ["node", "--max-old-space-size=96", "loader.mjs"]

FROM runtime AS test
USER root
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY test ./test
USER node

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS browser-runtime
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /opt/browser
COPY --from=dependencies /app/node_modules ./node_modules
# playwright-core's pinned browsers.json selects Chromium 159.0.8154.6, revision 1255.
RUN node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /run/readlater /run/browser && chown node:node /run/readlater /run/browser
COPY package.json content.mjs access.mjs browser.mjs browser-cli.mjs browser-service.mjs browser-network.mjs policy.mjs service.mjs slots.mjs ./
USER node
CMD ["node", "--max-old-space-size=96", "browser-service.mjs"]

FROM browser-runtime AS browser-test
COPY test/container/browser.test.mjs ./test/container/browser.test.mjs

FROM test AS network-audit
USER root
RUN apt-get update && apt-get install -y --no-install-recommends tcpdump=4.99.3-1 && rm -rf /var/lib/apt/lists/*
CMD ["node", "test/container/network-audit.mjs"]

FROM runtime AS production
