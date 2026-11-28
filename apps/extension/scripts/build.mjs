import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const outDir = resolve(rootDir, "dist");
const isWatch = process.argv.includes("--watch");

async function buildExtension() {
  const sharedDefine = {
    "process.env.NODE_ENV": JSON.stringify("production"),
  };

  // 1. UI pages (sidepanel.html + options.html) + public/ (manifest.json + icons)
  await build({
    configFile: false,
    root: rootDir,
    base: "./",
    publicDir: resolve(rootDir, "public"),
    plugins: [react()],
    define: sharedDefine,
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      minify: "esbuild",
      watch: isWatch ? {} : null,
      rollupOptions: {
        input: {
          sidepanel: resolve(rootDir, "sidepanel.html"),
          options: resolve(rootDir, "options.html"),
        },
        output: {
          entryFileNames: "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash].[ext]",
        },
      },
    },
  });

  // 2. Background Service Worker (single self-contained ES module: dist/background.js)
  await build({
    configFile: false,
    root: rootDir,
    publicDir: false,
    define: sharedDefine,
    build: {
      outDir,
      emptyOutDir: false,
      copyPublicDir: false,
      sourcemap: false,
      minify: "esbuild",
      watch: isWatch ? {} : null,
      lib: {
        entry: resolve(rootDir, "src/background/index.ts"),
        formats: ["es"],
        fileName: () => "background.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Content Script (single self-contained IIFE: dist/content.js — zero ES imports!)
  await build({
    configFile: false,
    root: rootDir,
    publicDir: false,
    define: sharedDefine,
    build: {
      outDir,
      emptyOutDir: false,
      copyPublicDir: false,
      sourcemap: false,
      minify: "esbuild",
      watch: isWatch ? {} : null,
      lib: {
        entry: resolve(rootDir, "src/content/index.ts"),
        name: "CreatorFlowContent",
        formats: ["iife"],
        fileName: () => "content.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  if (!isWatch) {
    console.log("[CreatorFlow] Chrome Extension MV3 built cleanly to", outDir);
  }
}

buildExtension().catch((err) => {
  console.error("[CreatorFlow] Extension build failed:", err);
  process.exit(1);
});
