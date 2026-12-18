import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const dir =
  process.env.TASK_NOTE_HOME ||
  join(homedir(), "Library/Application Support/Task Note");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(dir, "board.sqlite"));
db.exec("PRAGMA busy_timeout=3000;");
db.exec(readFileSync(new URL("../storage/schema.sql", import.meta.url), "utf8"));
const read = db.prepare("SELECT body FROM board WHERE id=1");
const write = db.prepare(
  "UPDATE board SET body=?,revision=revision+1 WHERE id=1",
);
const server = new McpServer({ name: "task-note", version: "1.3.0" });

// Use the same macOS file reconciler as the desktop client, even when its
// window is closed. Standalone MCP installations still work without the app.
const desktop = fileURLToPath(
  new URL("../../dist/Task Note.app/Contents/MacOS/TaskNote", import.meta.url),
);
function syncNotes() {
  if (process.platform === "darwin" && existsSync(desktop))
    execFileSync(desktop, ["--sync-notes"], {
      env: { ...process.env, TASK_NOTE_HOME: dir },
      stdio: "pipe",
    });
}

function tool(name, description, inputSchema, mutate, run) {
  server.registerTool(
    name,
    {
      description,
      inputSchema,
      annotations: { readOnlyHint: !mutate, openWorldHint: false },
    },
    (args) => {
      try {
        syncNotes();
        if (mutate) db.exec("BEGIN IMMEDIATE");
        const projects = JSON.parse(read.get().body);
        const result = run(projects, args);
        if (mutate) {
          write.run(JSON.stringify(projects));
          db.exec("COMMIT");
          try {
            syncNotes();
          } catch (e) {
            result.warning =
              (result.warning || "") +
              "数据库已保存，Markdown 将在下次访问时重试同步。" +
              e.message;
          }
        }
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        return {
          isError: true,
          content: [{ type: "text", text: error.message }],
        };
      }
    },
  );
}
const id = z.string().min(1);
const props = {
  title: z.string().trim().min(1).max(200),
  rank: z
    .number()
    .int()
    .min(1)
    .max(3)
    .describe("1 低、2 中、3 高，默认中")
    .optional(),
  note: z.string().optional(),
  refs: z
    .array(
      z.object({
        agent: z.string().optional(),
        project: z.string().optional(),
        name: z.string().optional(),
        id: z.string().optional(),
      }),
    )
    .optional(),
};
const dueAt = z
  .number()
  .int()
  .refine((value) => {
    const d = new Date(value);
    return (
      d.getFullYear() >= 1 &&
      d.getFullYear() <= 9999 &&
      !d.getMinutes() &&
      !d.getSeconds() &&
      !d.getMilliseconds()
    );
  }, "预期完成时间须为本地整点")
  .nullable()
  .optional()
  .describe("预期完成时间，Unix 毫秒，本地整点，传 null 清除");
function withDueWarning(rows, result) {
  if (result.done || result.dueAt == null) return result;
  let count = 0;
  for (const project of rows) {
    if (project.done) continue;
    for (const task of project.tasks)
      if (task.id !== result.id && !task.done && task.dueAt === result.dueAt)
        count++;
  }
  return count < 2
    ? result
    : { ...result, warning: `该时段已有 ${count} 个任务，请合理安排时间。` };
}
function create(fields) {
  const now = Date.now();
  return {
    id: randomUUID(),
    rank: 2,
    note: "",
    refs: [],
    progress: [],
    created: now,
    updated: now,
    done: null,
    ...fields,
  };
}
function project(rows, id) {
  const p = rows.find((p) => p.id === id);
  if (!p) throw Error("找不到项目，请先调用 list_projects");
  return p;
}
function task(rows, id) {
  for (const p of rows) {
    const t = p.tasks.find((t) => t.id === id);
    if (t) return [p, t];
  }
  throw Error("找不到任务，请先调用 list_tasks");
}
const summary = ({ id, title, rank, created, updated, done, dueAt }) => ({
  id,
  title,
  rank,
  created,
  updated: updated ?? created,
  dueAt: dueAt ?? null,
  done,
});
const peak = (p) =>
  Math.max(-1, ...p.tasks.filter((t) => !t.done).map((t) => t.rank));
const order = (a, b) =>
  Number(!!a.done) - Number(!!b.done) ||
  (a.done ? b.done - a.done : b.rank - a.rank);
tool(
  "list_projects",
  "列出项目和关联信息，时间为 Unix 毫秒",
  {},
  false,
  (rows) =>
    rows
      .sort((a, b) => order(a, b) || peak(b) - peak(a) || a.created - b.created)
      .map(({ tasks, ...p }) => ({
        ...p,
        remaining: tasks.filter((t) => !t.done).length,
      })),
);
tool("create_project", "新建项目", props, true, (rows, args) => {
  const p = create({ ...args, tasks: [] });
  rows.push(p);
  return p;
});
tool(
  "list_tasks",
  "按项目列出任务，省略项目时列出所有任务",
  { projectId: id.optional() },
  false,
  (rows, { projectId }) =>
    (projectId ? [project(rows, projectId)] : rows).flatMap((p) =>
      p.tasks
        .sort((a, b) => order(a, b) || a.created - b.created)
        .map((t) => ({
          ...summary(t),
          projectId: p.id,
          projectTitle: p.title,
        })),
    ),
);
tool(
  "create_task",
  "在指定项目内新建任务，已完成的项目会重新打开",
  { projectId: id, ...props, dueAt },
  true,
  (rows, { projectId, ...fields }) => {
    const p = project(rows, projectId),
      t = create(fields);
    p.tasks.push(t);
    p.done = null;
    p.updated = t.created;
    return withDueWarning(rows, t);
  },
);
tool(
  "get_task",
  "读取任务详情、关联对话与进度",
  { taskId: id },
  false,
  (rows, { taskId }) => {
    const [p, t] = task(rows, taskId);
    return {
      ...t,
      projectId: p.id,
      projectTitle: p.title,
      projectRefs: p.refs,
    };
  },
);
tool(
  "update_task",
  "只更新指定字段。note 和 refs 会覆盖原值，记录进度请用 append_progress",
  { taskId: id, ...props, dueAt, title: props.title.optional() },
  true,
  (rows, { taskId, ...fields }) => {
    const [, t] = task(rows, taskId);
    Object.assign(t, fields, { updated: Date.now() });
    return fields.dueAt == null ? summary(t) : withDueWarning(rows, summary(t));
  },
);
tool(
  "append_progress",
  "追加进度、结论或下一步，保留原文，不改变完成状态",
  {
    taskId: id,
    text: z.string().trim().min(1),
    source: z.string().trim().min(1).optional(),
  },
  true,
  (rows, { taskId, text, source }) => {
    const [, t] = task(rows, taskId);
    t.updated = Date.now();
    (t.progress ??= []).push({
      text,
      source: source || server.server.getClientVersion()?.name || "Agent",
      at: t.updated,
    });
    return summary(t);
  },
);
for (const complete of [true, false]) {
  tool(
    complete ? "complete_task" : "reopen_task",
    complete ? "标记任务完成" : "恢复任务及其所属项目",
    { taskId: id },
    true,
    (rows, { taskId }) => {
      const [p, t] = task(rows, taskId);
      if (!!t.done !== complete) {
        t.updated = Date.now();
        t.done = complete ? t.updated : null;
        if (!complete) p.done = null;
      }
      return complete ? summary(t) : withDueWarning(rows, summary(t));
    },
  );
}
await server.connect(new StdioServerTransport());
