# The sign-up service. Build from the repository root: docker build -f cloud/Dockerfile .
FROM node:24-bookworm-slim
WORKDIR /app
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY --from=docker:28-cli /usr/local/bin/docker /usr/local/bin/docker
COPY package.json pnpm-lock.yaml tsconfig.json ./
RUN pnpm install --frozen-lockfile
COPY src ./src
COPY cloud ./cloud
COPY web/public/favicon.svg ./web/public/
COPY docs/brand/social.png ./docs/brand/
CMD ["node_modules/.bin/tsx", "cloud/main.ts"]
