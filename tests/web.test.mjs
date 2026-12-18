import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWeb, webServer } from "../scripts/web.mjs";

test("网页版能加载首页、编辑器和静态资源", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "task-note-web-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await buildWeb(out);
  const server = webServer(out);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /editor\.bundle\.js/);
  for (const [, file] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const response = await fetch(url + file);
    assert.equal(response.status, 200, file);
    assert.ok((await response.text()).length > 0, file);
  }
  assert.equal((await fetch(url + "mcp.mjs")).status, 404);
});
