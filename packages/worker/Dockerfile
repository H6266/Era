# syntax=docker/dockerfile:1.7
FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY turbo.json ./
COPY tsconfig.json ./
COPY tsconfig.base.json ./
COPY apps/merchant-portal/package.json ./apps/merchant-portal/package.json
COPY packages/api/package.json ./packages/api/package.json
COPY packages/engine/package.json ./packages/engine/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
COPY packages/worker/package.json ./packages/worker/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY apps ./apps
COPY packages ./packages
RUN npm run build -- --filter=@era/worker
RUN npm prune --omit=dev

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
USER node
CMD ["node", "packages/worker/dist/index.js"]
