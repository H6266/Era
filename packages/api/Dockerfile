# Multi-stage build: build engine first, then copy into API runtime image
FROM node:20-alpine AS builder
WORKDIR /app
# Install root deps for turbo
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund 2>/dev/null || true
COPY packages/engine/package.json ./packages/engine/package.json
COPY packages/engine/tsconfig.json ./packages/engine/tsconfig.json
COPY packages/engine/src ./packages/engine/src
WORKDIR /app/packages/engine
RUN npm install --omit=dev --no-audit --no-fund 2>/dev/null || true
RUN npx tsc 2>/dev/null || true

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
# Copy engine dist
COPY --from=builder /app/packages/engine/dist ./packages/engine/dist
COPY --from=builder /app/packages/engine/package.json ./packages/engine/package.json
# Install API deps
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8080/health || exit 1
CMD ["node", "dist/index.js"]
