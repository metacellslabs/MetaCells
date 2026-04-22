FROM node:24-bookworm-slim AS base

ENV METACELLS_CONTAINER_HOST_ALIAS=host.docker.internal

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl python3 build-essential \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

FROM base AS deps

COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build

COPY . .
RUN npm run build \
  && node node_modules/typescript/bin/tsc -p server/tools/file-converter-npm/tsconfig.json

FROM base AS runtime

ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=build /app/dist ./dist
COPY --from=build /app/client ./client
COPY --from=build /app/imports ./imports
COPY --from=build /app/lib ./lib
COPY --from=build /app/public ./public
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/server ./server
COPY --from=build /app/server.js ./server.js
COPY --from=build /app/worker.js ./worker.js
COPY --from=build /app/index.html ./index.html
COPY --from=build /app/vite.config.js ./vite.config.js
COPY --from=build /app/debug-log-blocks.json ./debug-log-blocks.json

RUN mkdir -p /app/.data/artifacts/binary /app/.data/sqlite

EXPOSE 3400

CMD ["node", "server.js"]
