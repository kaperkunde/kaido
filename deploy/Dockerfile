# syntax=docker/dockerfile:1

# Kaido: built once, then `prisma migrate deploy` and `next start`.
# No build argument and no secret: every variable is read as the container starts.

FROM node:24.22.2-alpine AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# openssl is what Prisma's schema engine links against.
RUN apk add --no-cache openssl \
  && corepack disable && npm install -g --no-update-notifier pnpm@10.33.0

# Dependencies first: this layer survives every change that is not to them.
# Their postinstall generates the Prisma client, so it needs the schema.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc prisma.config.ts ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM node:24.22.2-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache openssl

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/deploy ./deploy
COPY --from=build --chown=node:node /app/package.json /app/prisma.config.ts /app/next.config.ts /app/tsconfig.json ./

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
ENTRYPOINT ["/bin/sh", "/app/deploy/entrypoint.sh"]
