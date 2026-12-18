import { build } from "esbuild";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const ui = join(root, "src", "ui");
export const webDir = join(root, "dist", "web");
const bundle = "editor.bundle.js";
const assets = new Map([
  ["index.html", "text/html"],
  ["theme.css", "text/css"],
  ["board.js", "text/javascript"],
  [bundle, "text/javascript"],
  ["mark.svg", "image/svg+xml"],
  ["chevron.svg", "image/svg+xml"],
]);

export async function buildWeb(out = webDir) {
  await mkdir(out, { recursive: true });
  for (const file of assets.keys()) {
    if (file !== bundle) await copyFile(join(ui, file), join(out, file));
  }
  await build({
    entryPoints: [join(ui, "note-editor.js")],
    outfile: join(out, bundle),
    bundle: true,
    minify: true,
  });
}

// Only serve the packaged UI, never the repository or a user data directory.
export function webServer(out = webDir) {
  return createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!assets.has(file)) return res.writeHead(404).end();
    try {
      const body = await readFile(join(out, file));
      res.writeHead(200, {
        "Content-Type": assets.get(file) + "; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      res.end(body);
    } catch {
      res.writeHead(500).end("Missing asset. Run npm run build:web");
    }
  });
}

if (process.argv[1] === import.meta.filename) await buildWeb(process.argv[2]);
