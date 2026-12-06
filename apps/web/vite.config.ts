import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/react-router") ||
            id.includes("/scheduler/")
          ) {
            return "vendor-react";
          }
          if (id.includes("/@webcontainer/")) {
            return "vendor-webcontainer";
          }
          if (id.includes("/pdfjs-dist/")) {
            return "vendor-pdfjs";
          }
          if (
            id.includes("/codemirror/") ||
            id.includes("/@codemirror/view/") ||
            id.includes("/@codemirror/state/") ||
            id.includes("/@codemirror/commands/") ||
            id.includes("/@codemirror/language/") ||
            id.includes("/@codemirror/autocomplete/") ||
            id.includes("/@codemirror/search/") ||
            id.includes("/@codemirror/lint/") ||
            id.includes("/@codemirror/theme-one-dark/") ||
            id.includes("/@lezer/common/") ||
            id.includes("/@lezer/highlight/") ||
            id.includes("/@lezer/lr/")
          ) {
            return "vendor-codemirror";
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
    proxy: {
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
      "/uploads": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
