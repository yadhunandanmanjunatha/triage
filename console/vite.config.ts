import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev (npm run dev), /api goes to the agent published on localhost:8080.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          charts: ["recharts"],
          motion: ["framer-motion"],
          icons: ["lucide-react"],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": process.env.AGENT_URL ?? "http://localhost:8080" },
  },
});
