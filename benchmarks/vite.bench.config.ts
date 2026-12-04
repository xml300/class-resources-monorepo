import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const webRoot = path.resolve(__dirname, "../apps/web");

export default defineConfig({
  root: webRoot,
  plugins: [react(), tailwindcss()],
  build: {
    target: "es2022",
    outDir: path.resolve(__dirname, "dist-bench"),
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(webRoot, "benchmark.html"),
    },
  },
});
