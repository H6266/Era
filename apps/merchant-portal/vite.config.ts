import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { IncomingMessage } from "node:http";
import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "../..", "");
  const apiProxy = (preserveSpaRoutes = true) => ({
    target: env.VITE_API_PROXY_TARGET || "http://localhost:8080",
    ...(preserveSpaRoutes
      ? {
          bypass: (request: IncomingMessage) =>
            request.headers.accept?.includes("text/html") ? request.url : undefined
        }
      : {})
  });

  return {
    envDir: "../..",
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: {
        "/v1": apiProxy(false),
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
  };
});
