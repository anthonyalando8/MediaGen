// packages/characters/scripts/run-lab.mjs
// Bundles lab-sheet.ts with esbuild (from the pnpm store), writes each sheet
// as HTML and screenshots it with headless Chrome.
//   node packages/characters/scripts/run-lab.mjs <outDir> [chromePath]
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const outDir = path.resolve(process.argv[2] ?? "lab-out");
const chrome = process.argv[3] ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
mkdirSync(outDir, { recursive: true });

const store = path.join(root, "node_modules/.pnpm");
const esb = readdirSync(store).filter((d) => d.startsWith("esbuild@")).sort().pop();
const require = createRequire(path.join(store, esb, "node_modules/esbuild/package.json"));
const esbuild = require("esbuild");

const bundle = path.join(outDir, "lab.bundle.mjs");
await esbuild.build({
  entryPoints: [path.join(here, "lab-sheet.ts")], bundle: true, format: "esm", platform: "node", outfile: bundle,
  nodePaths: [path.join(root, "packages/characters/node_modules")], logLevel: "warning",
});
const lab = await import(pathToFileURL(bundle).href + `?t=${Date.now()}`);
const sizes = { variants: [1400, 460], expressions: [1300, 1100], actions: [1500, 1800], visemes: [1300, 420], framing: [900, 560] };
for (const [name, html] of Object.entries(lab.sheets())) {
  const file = path.join(outDir, `${name}.html`);
  writeFileSync(file, html);
  const [w, h] = sizes[name] ?? [1200, 900];
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--window-size=${w},${h}`, `--screenshot=${path.join(outDir, `${name}.png`)}`, pathToFileURL(file).href], { stdio: "ignore" });
  console.log("wrote", path.join(outDir, `${name}.png`));
}
