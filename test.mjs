import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
test("MCP 项目、任务和多客户端追加进度", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "task-note-"));
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function connect(name) {
    const c = new Client({ name, version: "1" });
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["mcp.mjs"],
        env: { TASK_NOTE_HOME: dir },
      }),
    );
    clients.push(c);
    return async (name, args = {}) => {
      const r = await c.callTool({ name, arguments: args });
      if (r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
  }
  const a = await connect("A"),
    b = await connect("B");
  const tools = (await clients[0].listTools()).tools.map((tool) => tool.name);
  assert.equal(tools.length, 9);
  const { id: projectId } = await a("create_project", { title: "项目" });
  const dueAt = new Date(2027, 0, 2, 9).getTime();
  const { id: taskId, rank } = await b("create_task", {
    projectId,
    title: "验证",
    note: "保留",
    dueAt,
  });
  assert.equal(rank, 2);
  assert.equal((await a("list_tasks"))[0].dueAt, dueAt);
  await assert.rejects(b("update_task", { taskId, dueAt: dueAt + 60000 }));
  await a("update_task", { taskId, dueAt: dueAt + 3600000 });
  if (
    process.platform === "darwin" &&
    existsSync("dist/Task Note.app/Contents/MacOS/TaskNote")
  ) {
    const folder = join(dir, "Notes");
    const files = readdirSync(folder);
    assert.equal(files.length, 2);
    const note = join(
      folder,
      files.find((name) => name.startsWith("验证 - ") && name.endsWith(".md")),
    );
    assert.equal(readFileSync(note, "utf8"), "保留");
    writeFileSync(note, "# 外部编辑\n\n- [ ] 测试\n");
    assert.equal(
      (await a("get_task", { taskId })).note,
      "# 外部编辑\n\n- [ ] 测试\n",
    );
    await b("update_task", { taskId, note: "保留", title: "改名后" });
    assert.equal(readFileSync(note, "utf8"), "保留");
  }
  await Promise.all([
    a("append_progress", { taskId, text: "进度" }),
    b("append_progress", { taskId, text: "结论" }),
  ]);
  await a("update_task", { taskId, rank: 3 });
  const summary = "总结：已完成布局调整。\n下一步：核对实际窗口。";
  await b("append_progress", { taskId, source: "Codex", text: summary });
  const reader = await connect("重连");
  const task = await reader("get_task", { taskId });
  assert.equal(task.note, "保留");
  assert.equal(task.dueAt, dueAt + 3600000);
  await b("update_task", { taskId, dueAt: null });
  assert.equal((await reader("get_task", { taskId })).dueAt, null);
  assert.deepEqual(
    task.progress
      .slice(0, 2)
      .map((r) => r.source)
      .sort(),
    ["A", "B"],
  );
  assert.equal(task.progress.length, 3);
  assert.equal(task.progress[2].text, summary);
  assert.equal(task.progress[2].source, "Codex");
  assert.ok(task.progress.every((r) => r.at >= task.created));
  assert.equal(task.done, null);
  assert.equal((await b("list_tasks"))[0].rank, 3);
  await assert.rejects(a("complete_task", { taskId: "missing" }));
  assert.ok((await a("complete_task", { taskId })).done);
  assert.equal((await b("list_projects"))[0].remaining, 0);
  assert.equal((await b("reopen_task", { taskId })).done, null);
  assert.deepEqual((await a("get_task", { taskId })).progress, task.progress);

  const other = await a("create_project", { title: "另一个项目" });
  const first = await a("create_task", { projectId, title: "一", dueAt });
  const second = await b("create_task", {
    projectId: other.id,
    title: "二",
    dueAt,
  });
  assert.equal(second.warning, undefined);
  const third = await a("create_task", { projectId, title: "三", dueAt });
  assert.match(third.warning, /已有 2 个任务/);
  assert.equal((await a("get_task", { taskId: third.id })).warning, undefined);
  await b("complete_task", { taskId: first.id });
  assert.equal(
    (await a("update_task", { taskId: third.id, dueAt })).warning,
    undefined,
  );
  assert.match(
    (await b("update_task", { taskId, dueAt })).warning,
    /已有 2 个任务/,
  );
  assert.equal(
    (await b("update_task", { taskId, dueAt: dueAt + 3600000 })).warning,
    undefined,
  );
});
