# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY web ./web
# Server (dist) and the checkout page (web/dist); dev dependencies are dropped after the build.
RUN pnpm build && pnpm prune --prod

FROM node:24-bookworm-slim
ENV NODE_ENV=production SUDOPAY_DATA_DIR=/data PORT=8080
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY package.json ./
RUN printf '#!/bin/sh\nexec node /app/dist/cli.js reset-password "$@"\n' > /usr/local/bin/reset-password \
 && printf '#!/bin/sh\nexec node /app/dist/cli.js reset-2fa "$@"\n' > /usr/local/bin/reset-2fa \
 && printf '#!/bin/sh\nexec node /app/dist/cli.js rescue "$@"\n' > /usr/local/bin/rescue \
 && chmod +x /usr/local/bin/reset-password /usr/local/bin/reset-2fa /usr/local/bin/rescue \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
