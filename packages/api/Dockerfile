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
RUN npm run build -- --filter=@era/api
RUN npm prune --omit=dev

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1
CMD ["node", "packages/api/dist/index.js"]
