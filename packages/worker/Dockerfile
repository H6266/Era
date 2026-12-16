FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY turbo.json ./
COPY tsconfig.json ./
COPY packages ./packages
RUN npm ci --no-audit --no-fund
RUN npm run build -- --filter=@era/worker

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
CMD ["node", "packages/worker/dist/index.js"]
