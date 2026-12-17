import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/auth": "http://localhost:8080",
      "/merchant": "http://localhost:8080",
      "/payments": "http://localhost:8080",
      "/refunds": "http://localhost:8080",
      "/api-keys": "http://localhost:8080",
      "/webhooks": "http://localhost:8080",
      "/refund-policies": "http://localhost:8080",
      "/settlements": "http://localhost:8080",
      "/transfers": "http://localhost:8080",
      "/chargebacks": "http://localhost:8080",
      "/reconciliation": "http://localhost:8080",
      "/health": "http://localhost:8080"
    }
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"]
  }
});
