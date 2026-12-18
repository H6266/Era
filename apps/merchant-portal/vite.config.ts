import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { IncomingMessage } from "node:http";
import { defineConfig } from "vitest/config";

const apiProxy = (preserveSpaRoutes = true) => ({
  target: "http://localhost:8080",
  ...(preserveSpaRoutes
    ? {
        bypass: (request: IncomingMessage) =>
          request.headers.accept?.includes("text/html") ? request.url : undefined
      }
    : {})
});

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/auth": apiProxy(false),
      "/admin/auth": apiProxy(false),
      "/admin/api": apiProxy(false),
      "/merchant": apiProxy(),
      "/payments": apiProxy(),
      "/refunds": apiProxy(),
      "/api-keys": apiProxy(),
      "/webhooks": apiProxy(),
      "/refund-policies": apiProxy(),
      "/settlements": apiProxy(),
      "/transfers": apiProxy(),
      "/chargebacks": apiProxy(),
      "/reconciliation": apiProxy(),
      "/health": apiProxy()
    }
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"]
  }
});
