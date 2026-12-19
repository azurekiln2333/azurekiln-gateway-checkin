// Build a loadable Firefox 128+ MV3 extension directory from browser-extension/.
// Node built-ins only; no network, no bundler, no dependency installation.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const EXTENSION_SOURCE_DIR = resolve(here, "../browser-extension");

/** Copy the extension sources and swap in the Firefox manifest. */
export function buildFirefoxExtension(outDir, { sourceDir = EXTENSION_SOURCE_DIR } = {}) {
  if (typeof outDir !== "string" || !outDir.trim()) throw new TypeError("An output directory is required");
  const destination = resolve(outDir);
  if (destination === resolve(sourceDir)) throw new Error("The Firefox output directory must differ from browser-extension/");
  const manifest = readFileSync(join(sourceDir, "manifest.firefox.json"), "utf8");
  // The manifest must stay valid JSON before anything is written to disk.
  JSON.parse(manifest);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(sourceDir, destination, {
    recursive: true,
    filter: (source) => {
      const name = source.replace(/\\/g, "/").split("/").pop();
      return name !== "manifest.firefox.json";
    },
  });
  rmSync(join(destination, "manifest.firefox.json"), { force: true });
  writeFileSync(join(destination, "manifest.json"), manifest);
  return destination;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const out = args[0] && args[0] !== "--out" ? args[0] : args[1];
  if (!out) {
    console.error("Usage: node scripts/build-firefox-extension.mjs <output-dir>");
    process.exitCode = 1;
  } else {
    console.log(buildFirefoxExtension(out));
  }
}
