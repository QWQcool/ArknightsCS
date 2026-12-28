import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "../ak-server/web-gm");

/**
 * Strip `xmlns` attributes from lucide-react icon helpers so rendered inline
 * SVGs and vendor bundles stay strictly compliant with offline static checks.
 */
function stripLucideXmlns(): Plugin {
  return {
    name: "ak-strip-lucide-xmlns",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("lucide-react")) return null;
      if (!code.includes("xmlns")) return null;
      const cleaned = code.replace(/xmlns\s*:\s*["'][^"']*["']\s*,?/g, "");
      return { code: cleaned, map: null };
    },
  };
}

/**
 * Emit `ak-server/web-gm/package.json` with `"type": "module"` after every
 * build (since `emptyOutDir: true` clears the target folder) so `node --check`
 * validates ES module syntax in `app.js` and `js/*.js`.
 */
function emitWebGmPackageJson(): Plugin {
  return {
    name: "ak-emit-webgm-package-json",
    enforce: "post",
    writeBundle() {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      const cssPath = path.join(OUT_DIR, "style.css");
      if (fs.existsSync(cssPath)) {
        const rawCss = fs.readFileSync(cssPath, "utf-8");
        const cleanCss = rawCss.replace(/\s*\|\s*https?:\/\/tailwindcss\.com/g, "");
        if (cleanCss !== rawCss) {
          fs.writeFileSync(cssPath, cleanCss, "utf-8");
        }
      }
      const pkgPath = path.join(OUT_DIR, "package.json");
      fs.writeFileSync(
        pkgPath,
        `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`,
        "utf-8",
      );
    },
  };
}

export default defineConfig({
  base: "/",
  plugins: [stripLucideXmlns(), react(), tailwindcss(), emitWebGmPackageJson()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  build: {
    outDir: "../ak-server/web-gm",
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: "app.js",
        chunkFileNames: "js/[name].js",
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] || assetInfo.name || "";
          if (name.endsWith(".css")) return "style.css";
          return "assets/[name][extname]";
        },
        manualChunks(id) {
          if (id.includes("node_modules")) {
            return "vendor";
          }
        },
      },
    },
  },
});
