ARG NODE_IMAGE=node:24.19.0-trixie-slim@sha256:0711b541c1c33a8a530ac4f0d391baa9a15b3d804695b1b24a47daa5fb60e74d

FROM ${NODE_IMAGE} AS build

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}

WORKDIR /app

RUN test "$(dpkg --print-architecture)" = amd64
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY alias.ts tsconfig.json pumped.config.ts ./
COPY src ./src

RUN pnpm build && pnpm prune --prod --ignore-scripts

FROM ${NODE_IMAGE} AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    MMSHORT_BASE_URL=http://localhost:3000 \
    MMSHORT_DATA_FILE=/data/diagrams.sqlite

WORKDIR /app

RUN mkdir /data && chown node:node /data

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER node

VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "const socket = require('node:net').connect({ host: '127.0.0.1', port: Number(process.env.PORT ?? 3000) }); const fail = () => { socket.destroy(); process.exit(1) }; socket.setTimeout(4000, fail); socket.once('error', fail); socket.once('connect', () => socket.end())"]

CMD ["node", "dist/server.mjs"]
