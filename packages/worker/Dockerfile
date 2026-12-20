FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY turbo.json ./
COPY tsconfig.json ./
COPY packages ./packages
RUN npm ci --legacy-peer-deps --no-audit --no-fund
RUN npm run build -- --filter=@era/worker
RUN npm prune --omit=dev --legacy-peer-deps

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
USER node
CMD ["node", "packages/worker/dist/index.js"]
