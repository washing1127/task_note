import { EditorState, StateEffect, StateField, Compartment } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { parser, GFM } from "@lezer/markdown";

const markdown = parser.configure(GFM);
const focus = StateEffect.define();
const focused = StateField.define({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(focus)) return effect.value;
    return value;
  },
});
const parsed = StateField.define({
  create: state => markdown.parse(state.doc.toString()),
  update: (tree, tr) => tr.docChanged ? markdown.parse(tr.newDoc.toString()) : tree,
});

class Picture extends WidgetType {
  constructor(url, alt) {
    super();
    this.url = url;
    this.alt = alt;
  }
  eq(other) { return other.url === this.url && other.alt === this.alt; }
  toDOM(view) {
    const image = document.createElement("img");
    image.className = "md-image";
    image.alt = this.alt || "图片";
    image.title = "点击编辑图片链接";
    image.referrerPolicy = "no-referrer";
    image.draggable = false;
    image.onload = image.onerror = () => view.requestMeasure();
    image.src = this.url;
    return image;
  }
  ignoreEvent() { return false; }
}

class ListSymbol extends WidgetType {
  constructor(text) {
    super();
    this.text = text;
  }
  eq(other) { return this.text === other.text; }
  toDOM() {
    const symbol = document.createElement("span");
    symbol.className = "md-bullet";
    symbol.textContent = this.text;
    return symbol;
  }
  ignoreEvent() { return false; }
}

// Lezer omits empty TableCell nodes. Use delimiter positions to preserve blanks.
function tableCells(row, doc) {
  const edges = row.getChildren("TableDelimiter").map(d => d.from);
  if (edges[0] !== row.from) edges.unshift(row.from - 1);
  if (edges.at(-1) !== row.to - 1) edges.push(row.to);
  return edges.slice(1).map((end, i) => {
    const from = edges[i] + 1;
    const raw = doc.sliceString(from, end);
    return { from: from + raw.length - raw.trimStart().length, text: raw.trim().replaceAll("\\|", "|") };
  });
}

class TablePreview extends WidgetType {
  constructor(node, doc) {
    super();
    this.from = node.from;
    this.raw = doc.sliceString(node.from, node.to);
    const rule = node.getChild("TableDelimiter");
    this.align = doc.sliceString(rule.from, rule.to).trim().replace(/^\||\|$/g, "")
      .split("|").map(s => {
        const col = s.trim();
        return col.endsWith(":") ? (col.startsWith(":") ? "center" : "right") : "left";
      });
    this.rows = [node.getChild("TableHeader"), ...node.getChildren("TableRow")]
      .map(row => tableCells(row, doc));
  }
  eq(other) { return this.from === other.from && this.raw === other.raw; }
  toDOM(view) {
    const wrap = document.createElement("div");
    wrap.className = "md-table";
    const table = document.createElement("table");
    table.title = "点击编辑 Markdown 表格";
    wrap.append(table);
    const head = table.createTHead();
    const body = table.createTBody();
    this.rows.forEach((cells, i) => {
      const row = (i ? body : head).insertRow();
      this.align.forEach((align, j) => {
        const cell = document.createElement(i ? "td" : "th");
        cell.style.textAlign = align;
        cell.textContent = cells[j]?.text || "";
        cell.onmousedown = event => {
          if (event.button !== 0) return;
          event.preventDefault();
          const anchor = cells[j]?.from ?? cells.at(-1)?.from ?? this.from;
          view.dispatch({ selection: { anchor }, scrollIntoView: true });
          view.focus();
        };
        row.append(cell);
      });
    });
    return wrap;
  }
}

const marks = {
  StrongEmphasis: "bold", Emphasis: "italic", Strikethrough: "strike",
  InlineCode: "inline-code", Link: "link", TaskMarker: "check",
  ListMark: "bullet", CodeInfo: "syntax", CodeMark: "syntax",
};
function renderMarkdown(state) {
  const { doc } = state;
  const selection = state.selection.main;
  const start = doc.lineAt(selection.from).from;
  const end = doc.lineAt(selection.to).to;
  const editing = state.field(focused);
  const ranges = [];
  const hide = (a, b) => ranges.push(Decoration.replace({}).range(a, b));
  const mark = (a, b, type) => {
    if (b > a) ranges.push(Decoration.mark({ class: "md-" + type }).range(a, b));
  };
  state.field(parsed).iterate({
    enter({ name, from, to, node }) {
      const active = editing && start <= to && end >= from;
      if (name === "Table") {
        if (!active) {
          const widget = new TablePreview(node, doc);
          ranges.push(Decoration.replace({ widget, block: true }).range(from, to));
        }
        return false;
      }
      if (!active && name === "ListMark" && node.parent.parent.name === "BulletList") {
        const task = node.parent.getChild("Task")?.getChild("TaskMarker");
        const text = !task ? "•" : doc.sliceString(task.from, task.to) === "[ ]" ? "☐" : "☑";
        ranges.push(Decoration.replace({ widget: new ListSymbol(text) }).range(from, task?.to ?? to));
      } else if (!active && name === "TaskMarker") {
        return false;
      }
      if (name === "Image") {
        const target = node.getChild("URL");
        if (!target) return false;
        const url = doc.sliceString(target.from, target.to);
        if (!/^https?:\/\//i.test(url)) return false;
        const alt = doc.sliceString(from + 2, node.getChildren("LinkMark")[1]?.from ?? from + 2);
        const widget = new Picture(url, alt);
        // Keep the image visible on its own line while its URL is being edited.
        if (active) ranges.push(Decoration.widget({ widget, side: 1 }).range(to));
        else ranges.push(Decoration.replace({ widget }).range(from, to));
        return false;
      }
      if (/^ATXHeading/.test(name)) mark(from, to, "h" + name.slice(-1));
      if (name === "Blockquote" || name === "FencedCode" || name === "CodeBlock") {
        const cls = name === "Blockquote" ? "quote" : "code";
        for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++)
          ranges.push(Decoration.line({ class: "md-" + cls }).range(doc.line(n).from));
      }
      if (name === "Link" && !active) {
        const closing = node.getChildren("LinkMark")[1];
        if (closing) {
          hide(from, from + 1);
          mark(from + 1, closing.from, "link");
          hide(closing.from, to);
          return false;
        }
      }
      if (name === "HeaderMark" || name === "QuoteMark" || name === "EmphasisMark" ||
          name === "StrikethroughMark" ||
          (name === "CodeMark" && node.parent.name === "InlineCode")) {
        if (active) mark(from, to, "syntax");
        else {
          const space = (name === "HeaderMark" || name === "QuoteMark") &&
            doc.sliceString(to, to + 1) === " ";
          hide(from, space ? to + 1 : to);
        }
      } else if (marks[name]) mark(from, to, marks[name]);
    },
  });
  return Decoration.set(ranges, true);
}

// Decorations only change the view. Never serialize rendered HTML into a note.
const preview = EditorView.decorations.compute(
  [parsed, focused, "selection"], renderMarkdown,
);
const lock = new Compartment();
window.createNoteEditor = (field, onPaste) => {
  const extensions = [
    history(), keymap.of([...historyKeymap, ...defaultKeymap]),
    EditorView.lineWrapping, placeholder(field.placeholder),
    EditorView.contentAttributes.of({ "aria-label": "详情", spellcheck: "false" }),
    lock.of(EditorState.readOnly.of(false)),
    EditorView.domEventObservers({
      focus(_, view) { queueMicrotask(() => view.dispatch({ effects: focus.of(true) })); },
      blur(_, view) { queueMicrotask(() => view.dispatch({ effects: focus.of(false) })); },
    }),
    focused, parsed, preview,
    EditorView.updateListener.of(update => {
      if (!update.docChanged) return;
      field.value = update.state.doc.toString();
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }),
  ];
  const view = new EditorView({ extensions });
  field.after(view.dom);
  field.hidden = true;
  field.labels[0].onclick = e => { e.preventDefault(); view.focus(); };
  view.dom.addEventListener("paste", onPaste, true);
  return {
    reset(text) {
      view.setState(EditorState.create({ doc: text, extensions }));
      view.scrollDOM.scrollTop = 0;
    },
    selection() { return view.state.selection.main; },
    readOnly(value) {
      view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(value)) });
    },
    insert(text, range = view.state.selection.main) {
      const { from, to } = range;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
    },
  };
};
