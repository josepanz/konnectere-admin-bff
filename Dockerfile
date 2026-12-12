# syntax=docker/dockerfile:1.7
# konnectere:keep (runtime sin npm, corepack ni yarn: el tar embebido de npm trae hallazgos HIGH de Trivy image)
# Plantilla Konnectere: BFF NestJS. Reemplazar <mod> por el id del módulo (auth, admin, crm).
ARG NODE_VERSION=24
ARG PNPM_VERSION=12.29.0
ARG MODULE_ID=admin

FROM node:${NODE_VERSION}-alpine AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
WORKDIR /app

# --- deps ---
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* ./
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    pnpm fetch

# --- build ---
FROM deps AS build
COPY . .
RUN --mount=type=secret,id=npm_token \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f /run/secrets/npm_token ]; then \
      echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/npm_token)" >> /root/.npmrc; \
    fi; \
    pnpm install --frozen-lockfile --offline \
    && (test ! -f prisma/schema.prisma || pnpm exec prisma generate) \
    && pnpm build
# Archivos opcionales del runtime (Prisma). Se juntan en /app/.runtime sólo si existen, así el COPY final
# no falla en BFFs sin Prisma y no hay que descomentar nada.
RUN mkdir -p /app/.runtime \
    && for f in prisma prisma.config.ts; do [ ! -e "$f" ] || cp -R "$f" /app/.runtime/; done

# --- prune: sólo dependencias de producción ---
FROM build AS prod-deps
RUN pnpm prune --prod

# --- runtime ---
FROM node:${NODE_VERSION}-alpine AS runtime
ARG MODULE_ID
ENV NODE_ENV=production PORT=3000 MODULE_ID=${MODULE_ID}
# Sin npm, corepack ni yarn (no se usan en runtime: el entrypoint es `node`).
RUN apk add --no-cache tini \
    && rm -rf /usr/local/lib/node_modules /usr/local/include /usr/local/bin/npm /usr/local/bin/npx \
              /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /tmp/* /var/cache/apk/*
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
# prisma/ y prisma.config.ts (si existen; el CLI de Prisma es dependencia de producción para `migrate deploy`).
COPY --from=build --chown=node:node /app/.runtime/ ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/'+process.env.MODULE_ID+'/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
