(() => {
  const now = Date.now();
  let seq = 0;
  function item(title, done = false) {
    return {
      title,
      id: crypto.randomUUID(),
      created: now - 86400000 + seq++ * 1000,
      done: done ? now - seq * 60000 : null,
      rank: 2,
      note: "",
      progress: [],
      refs: [],
    };
  }
  function project(name, open, closed) {
    return {
      ...item(name),
      tasks: [...open.map((t) => item(t)), ...closed.map((t) => item(t, true))],
    };
  }
  const sample = [
    project(
      "Task Note",
      [
        "优化任务排序",
        "测试备份恢复",
        "接入 MCP",
        "调整窗口布局",
        "设计应用图标",
        "适配深色模式",
        "整理开发文档",
      ],
      [
        "确认数据结构",
        "完成项目列表",
        "设计任务卡片",
        "新增搜索框",
        "接入本地存储",
        "验证任务恢复",
      ],
    ),
    project(
      "个人网站",
      ["更新首页", "整理文章", "检查移动端", "配置域名"],
      ["购买域名", "搭建站点", "导入文章"],
    ),
    project("开发工具", ["整理脚本", "补充文档"], []),
  ];
  sample[0].refs = [{ agent: "Codex", project: "task_note" }];
  sample[0].tasks[0].note =
    "按项目优先级排序，再比较项目中未完成任务的最高优先级。";
  sample[0].tasks[0].progress = [
    {
      at: now - 7200000,
      source: "Codex",
      text: "已验证同优先级下的创建时间顺序。下一步检查完成任务后项目的位置。",
    },
  ];
  localStorage.setItem("task-note.v1", JSON.stringify(sample));
  document.addEventListener("DOMContentLoaded", () => {
    const preview = document.createElement("small");
    preview.textContent = "交互预览 · 退出后重置";
    document.querySelector("main").append(preview);
  });
})();
