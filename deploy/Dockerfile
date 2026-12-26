# One file, three images: `setup` (migrations and first data), `api` and `web`. Build from the top folder of the repository.
FROM node:22-bookworm AS build
RUN npm install --global pnpm@10.28.0
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 CI=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

FROM build AS api-build
COPY apps/api apps/api
RUN pnpm --filter api build && pnpm --filter api deploy --legacy --prod /out && cp -r apps/api/dist /out/

FROM build AS web-build
ARG NEXT_PUBLIC_MAP_TILES=
ENV API_INTERNAL_URL=http://api:4000 NEXT_PUBLIC_MAP_TILES=$NEXT_PUBLIC_MAP_TILES
COPY apps/web apps/web
RUN pnpm --filter web build && cp -r apps/web/public apps/web/.next/standalone/apps/web/ && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/

FROM api-build AS setup
ENV NODE_ENV=production
WORKDIR /app/apps/api
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/setup.js"]

FROM node:22-bookworm-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api-build /out ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=web-build /app/apps/web/.next/standalone ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/login').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]
