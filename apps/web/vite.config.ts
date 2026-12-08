import crypto from "node:crypto";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const BUILD_ID = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;

function versionManifestPlugin(buildId: string): Plugin {
  return {
    name: "version-manifest",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({
          buildId,
          builtAt: new Date().toISOString(),
        }),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), versionManifestPlugin(BUILD_ID)],
  define: {
    __APP_BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  build: {
    target: ["es2022", "chrome111", "edge111"],
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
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
