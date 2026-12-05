// apps/editor/vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true, // reachable from outside the container (docker/editor.Dockerfile)
    // Bind-mounted source on Windows/macOS Docker hosts doesn't deliver file
    // change events into the container, so HMR silently serves stale code.
    // docker-compose.override.yml sets VITE_USE_POLLING=1 for the dev container.
    watch: process.env.VITE_USE_POLLING ? { usePolling: true, interval: 300 } : undefined,
  },
  preview: {
    port: 5173,
    host: true,
  },
});