import { execFileSync, spawn } from "node:child_process";
import { buildWeb, webDir, webServer } from "./web.mjs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const mac = process.platform === "darwin";
const [action, target = mac ? "macos" : "web", ...flags] = process.argv.slice(2);
const start = action === "start";

if (!["start", "build"].includes(action) || !["web", "macos"].includes(target)) {
  console.error("Usage: node scripts/run.mjs <start|build> [macos|web] [--no-open]");
  process.exit(1);
}

if (target === "macos") {
  if (!mac) {
    console.error("桌面版需要 macOS。请用 npm run start:web 启动网页版。");
    process.exit(1);
  }
  execFileSync("bash", ["scripts/build-macos.sh"], { cwd: root, stdio: "inherit" });
  const app = join(root, "dist", "Task Note.app");
  console.log(app);
  if (start) execFileSync("open", [app]);
} else {
  await buildWeb();
  if (start) serveWeb();
  else console.log(webDir);
}

function serveWeb() {
  const port = Number(process.env.PORT || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PORT 须为 1 到 65535 的整数。");
    process.exit(1);
  }
  const host = "127.0.0.1";
  const url = `http://${host}:${port}/`;
  const server = webServer();
  server.on("error", error => {
    console.error(error.code === "EADDRINUSE" ? `端口 ${port} 已占用，请先检查 ${url}` : error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log(`Task Note  ${url}  (Ctrl+C 停止)`);
    if (flags.includes("--no-open")) return;
    const command = mac ? "open" : process.platform === "win32" ? "rundll32.exe" : "xdg-open";
    const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
    const browser = spawn(command, args, { stdio: "ignore", detached: true });
    browser.on("error", () => console.warn("请在浏览器中打开 " + url));
    browser.unref();
  });
}
