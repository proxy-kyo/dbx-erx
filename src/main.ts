import {
  defaultState,
  parseState,
  partitionTables,
  filterTables,
  tableLabel,
  qualifiedTableLabel,
  type SearchScope,
  levels,
  stateKey,
  serializeState,
  loadState,
  saveState,
  addManualRelation,
  type ViewState,
  type DetailLevel,
  type Diagram,
  type Storage,
  type Position,
  MAX_POSITION,
} from "./domain.ts";
import { loadDiagram, type HostContext, type QueryHost } from "./metadata.ts";
import {
  layoutDiagram,
  organizedTablePositions,
  renderCanvas,
} from "./canvas.ts";
import {
  parseCanvasFile,
  parseLayoutFile,
  serializeCanvasFile,
  serializeLayoutFile,
} from "./canvas-file.ts";
import "./style.css";

interface Host extends QueryHost {
  ready: Promise<HostContext>;
  storage: Storage;
  onContext(listener: (context: HostContext) => void): () => void;
  saveFile?(
    options: { fileName: string; contentType: string },
    data: Uint8Array,
  ): Promise<{ path: string } | null>;
  copy?(text: string): Promise<unknown>;
}
declare global {
  interface Window {
    dbxPlugin?: Host;
  }
}
const app = document.querySelector<HTMLElement>("#app");
if (!app) throw new Error("Missing app root");
app.innerHTML = `
<div class="toolbar">
  <span class="brand">ER X</span>
  <span id="scope" class="scope" aria-label="已打开的数据库">数据库关系图</span>
  <div id="levels" class="segments" aria-label="显示粒度"></div>
  <button id="organize">整理画布</button><button id="undo" title="撤销（Ctrl+Z）">撤销</button><button id="redo" title="重做（Ctrl+Y 或 Ctrl+Shift+Z）">重做</button>
  <button id="refresh">刷新</button><button id="import-database">导入库</button><button id="export">保存画布</button><button id="import">引入画布</button>
</div>
<div class="workspace" id="workspace"><aside class="outline" id="outline" aria-label="选择栏"><div class="table-filter">
    <input id="table-search" type="search" aria-label="过滤表" placeholder="输入关键词">
    <div class="search-scope"><select id="search-scope" aria-label="搜索对象">
      <option value="all">全部</option><option value="table">表名</option><option value="column">字段名</option>
    </select></div>
  </div><div id="tables"></div></aside>
  <div class="splitter" id="splitter" role="separator" aria-label="调整选择栏宽度" aria-orientation="vertical" aria-controls="outline" tabindex="0"></div>
  <section class="canvas-panel" aria-label="画布栏"><div class="canvas" id="canvas"></div></section></div>
<div class="status" role="status" id="status"></div>
<dialog id="state-dialog" aria-labelledby="dialog-title"><h2 id="dialog-title"></h2><p id="dialog-help"></p>
<p id="export-options"><label><input type="checkbox" id="layout-only"> 仅保存布局</label></p>
<textarea id="json" aria-label="画布文件内容" spellcheck="false"></textarea><input type="file" accept=".dbml,.json" id="file" aria-label="选择画布文件" hidden>
<p id="recent-export-row"><label for="recent-export">最近导出文件</label> <select id="recent-export"></select></p>
<p id="dialog-error" role="alert"></p><footer><button id="close">关闭</button><button id="copy">复制内容</button><button id="download">保存文件</button><button id="apply">引入</button></footer></dialog>
<dialog id="database-dialog" aria-labelledby="database-title"><h2 id="database-title">管理库</h2><ul id="imported-databases" aria-label="已导入的数据库"></ul><form id="database-form">
  <div id="database-entry"><label for="database-name">数据库名</label><input id="database-name" type="text" required autocomplete="off" spellcheck="false"></div>
  <p id="database-error" role="alert"></p><footer><button id="database-close" type="button">关闭</button><button id="database-apply">导入</button></footer>
</form></dialog>`;
function get<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error("Missing element: " + id);
  return el as T;
}
const host = window.dbxPlugin;
const scopeLabel = get("scope"),
  tableList = get("tables"),
  canvas = get("canvas"),
  status = get("status");
const tableSearch = get<HTMLInputElement>("table-search");
const workspace = get("workspace");
const outline = get("outline");
const splitter = get("splitter");
const searchScope = get<HTMLSelectElement>("search-scope");
const levelButtons = get("levels"),
  refreshButton = get<HTMLButtonElement>("refresh");
const exportButton = get<HTMLButtonElement>("export"),
  importButton = get<HTMLButtonElement>("import");
const undoButton = get<HTMLButtonElement>("undo");
const redoButton = get<HTMLButtonElement>("redo");
const organizeButton = get<HTMLButtonElement>("organize");
const importDatabaseButton = get<HTMLButtonElement>("import-database");
const databaseDialog = get<HTMLDialogElement>("database-dialog");
const databaseName = get<HTMLInputElement>("database-name");
const databaseError = get("database-error");
const databaseApply = get<HTMLButtonElement>("database-apply");
const databaseClose = get<HTMLButtonElement>("database-close");
const importedDatabasesList = get("imported-databases");
const dialog = get<HTMLDialogElement>("state-dialog"),
  json = get<HTMLTextAreaElement>("json");
const layoutOnly = get<HTMLInputElement>("layout-only");
const recentExport = get<HTMLSelectElement>("recent-export");
const recentExportKey = "er-x:recent-exports";
const file = get<HTMLInputElement>("file"),
  apply = get<HTMLButtonElement>("apply"),
  close = get<HTMLButtonElement>("close"),
  copy = get<HTMLButtonElement>("copy"),
  download = get<HTMLButtonElement>("download");
let context: HostContext = {};
let key: string | undefined;
let state = defaultState();
let baseDiagram: Diagram = { tables: [], relations: [] };
let importedDiagrams = new Map<string, Diagram>();
interface CanvasEdit {
  state: ViewState;
  catalogs: Map<string, Diagram>;
}
const undoHistory: CanvasEdit[] = [];
const redoHistory: CanvasEdit[] = [];
let diagram = baseDiagram;
let snapshotDatabase: string | undefined;
let liveLayout = false;
let recentExports: string[] = [];
let recentExportsReady: Promise<void> | undefined;
let liveSidebar = { width: "", search: "", scope: "all" };
let generation = 0;
let loading = false;
let saves = Promise.resolve();
const tableDragType = "application/x-er-x-table";
let draggedTable: string | undefined;
const levelLabels: Record<DetailLevel, string> = {
  compact: "紧凑",
  keys: "关联键",
  full: "全部",
};
function setStatus(message: string, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}
function empty(message: string) {
  const node = document.createElement("div");
  node.className = "empty";
  node.textContent = message;
  canvas.replaceChildren(node);
}
function button(label: string, action: () => void) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = action;
  return b;
}
function persist() {
  if (!host || !key || snapshotDatabase !== undefined) return;
  const snapshot = parseState(JSON.parse(serializeState(state)));
  const storageKey = key;
  const revision = generation;
  saves = saves
    .catch(() => {})
    .then(() => saveState(host.storage, storageKey, snapshot))
    .catch((error) => {
      if (revision === generation)
        setStatus("状态保存失败：" + String(error), true);
    });
}
function liveDatabase() {
  return context.database ?? context.name ?? context.schema ?? "";
}
function currentDatabase() {
  return snapshotDatabase ?? liveDatabase();
}
function tableLevels() {
  return new Map(Object.entries(state.tableLevels ?? {}));
}
function currentSearchScope(): SearchScope {
  return searchScope.value === "table" || searchScope.value === "column"
    ? searchScope.value
    : "all";
}
function updateDiagram() {
  const catalogs = [baseDiagram, ...importedDiagrams.values()];
  const hidden = new Set(state.hiddenRelationIds);
  diagram = {
    tables: catalogs.flatMap((catalog) => catalog.tables),
    relations: [
      ...catalogs.flatMap((catalog) =>
        catalog.relations.filter(({ id }) => !hidden.has(id)),
      ),
      ...(state.manualRelations ?? []),
    ],
  };
}
function applyEdit(next: CanvasEdit) {
  const diagramChanged =
    importedDiagrams !== next.catalogs ||
    state.manualRelations !== next.state.manualRelations ||
    state.hiddenRelationIds !== next.state.hiddenRelationIds;
  state = next.state;
  importedDiagrams = next.catalogs;
  if (diagramChanged) updateDiagram();
  render();
  persist();
}
function edit(next: ViewState, catalogs = importedDiagrams) {
  undoHistory.push({ state, catalogs: importedDiagrams });
  redoHistory.length = 0;
  applyEdit({ state: next, catalogs });
}
function traverseHistory(redo: boolean) {
  if (loading) return;
  const previous = (redo ? redoHistory : undoHistory).pop();
  if (!previous) return;
  (redo ? undoHistory : redoHistory).push({
    state,
    catalogs: importedDiagrams,
  });
  applyEdit(previous);
}
function clearHistory() {
  undoHistory.length = redoHistory.length = 0;
}
function addTable(id: string, position?: Position) {
  const { available } = partitionTables(diagram.tables, state.canvasTableIds);
  if (loading || !available.some((table) => table.id === id)) return;
  edit({
    ...state,
    canvasTableIds: [...state.canvasTableIds, id],
    tablePositions: position
      ? { ...state.tablePositions, [id]: position }
      : state.tablePositions,
    selected: id,
  });
  if (!position) {
    Array.from(canvas.querySelectorAll<HTMLElement>("[data-table-id]"))
      .find((node) => node.dataset.tableId === id)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}
function removeTable(id: string) {
  const tablePositions = { ...state.tablePositions };
  const tableLevels = { ...state.tableLevels };
  delete tablePositions[id];
  delete tableLevels[id];
  edit({
    ...state,
    tablePositions,
    tableLevels,
    canvasTableIds: state.canvasTableIds.filter((tableId) => tableId !== id),
    selected: state.selected === id ? undefined : state.selected,
  });
}
function renderTableList() {
  const { available } = partitionTables(diagram.tables, state.canvasTableIds);
  const matches = filterTables(
    available,
    tableSearch.value,
    currentSearchScope(),
  );
  tableList.replaceChildren();
  for (const table of matches) {
    const name = button("", () => addTable(table.id));
    const qualifiedName = qualifiedTableLabel(table);
    name.title = [qualifiedName, table.comment].filter(Boolean).join("\n");
    name.setAttribute("aria-label", qualifiedName + "，加入画布");
    name.className = "available-table";
    name.draggable = true;
    name.ondragstart = (event) => {
      if (!event.dataTransfer) return;
      draggedTable = table.id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(tableDragType, table.id);
    };
    name.ondragend = () => {
      draggedTable = undefined;
    };
    const heading = document.createElement("span");
    heading.className = "available-table-heading";
    const label = document.createElement("span");
    label.textContent = tableLabel(table);
    heading.append(label);
    if (table.schema) {
      const schema = document.createElement("span");
      schema.className = "table-schema";
      schema.textContent = table.schema;
      heading.append(schema);
    }
    name.append(heading);
    if (table.comment) {
      const comment = document.createElement("span");
      comment.className = "available-table-comment";
      comment.textContent = table.comment;
      name.append(comment);
    }
    tableList.append(name);
  }
  if (!matches.length && (key || snapshotDatabase !== undefined)) {
    const hint = document.createElement("p");
    hint.className = "list-hint";
    hint.textContent = available.length ? "没有匹配的表" : "暂无可用表";
    tableList.append(hint);
  }
}

function retainCanvasTables(
  saved: ViewState,
  catalogs = importedDiagrams,
): ViewState {
  const loadedIds = new Set(
    [baseDiagram, ...catalogs.values()].flatMap(({ tables }) =>
      tables.map(({ id }) => id),
    ),
  );
  const unavailableDatabases = new Set(
    (saved.importedDatabases ?? []).filter((name) => !catalogs.has(name)),
  );
  const canvasTableIds = saved.canvasTableIds.filter((id) => {
    if (loadedIds.has(id)) return true;
    if (!unavailableDatabases.size) return false;
    try {
      const parts: unknown = JSON.parse(id);
      return (
        Array.isArray(parts) &&
        parts.length === 3 &&
        parts.every((part) => typeof part === "string") &&
        unavailableDatabases.has(parts[0])
      );
    } catch {
      return false;
    }
  });
  return {
    ...saved,
    canvasTableIds,
    tablePositions: Object.fromEntries(
      canvasTableIds
        .filter((id) => Object.hasOwn(saved.tablePositions, id))
        .map((id) => [id, saved.tablePositions[id]]),
    ),
  };
}

function render() {
  const isSnapshot = snapshotDatabase !== undefined;
  const editable = Boolean(key || isSnapshot) && !loading;
  const { placed } = partitionTables(diagram.tables, state.canvasTableIds);
  const primary = currentDatabase();
  const imports = [...new Set(state.importedDatabases)].filter(
    (name) => name !== primary,
  );
  scopeLabel.textContent =
    [primary, imports.join(", ")].filter(Boolean).join(" | ") || "数据库关系图";
  scopeLabel.title = [primary, ...imports].filter(Boolean).join("\n");
  levelButtons.replaceChildren(
    ...levels.map((level) => {
      const b = button(levelLabels[level], () => {
        if (state.detailLevel !== level) edit({ ...state, detailLevel: level });
      });
      b.setAttribute("aria-pressed", String(state.detailLevel === level));
      b.disabled = !editable;
      return b;
    }),
  );
  exportButton.disabled = !editable;
  organizeButton.disabled = !editable || !placed.length;
  undoButton.disabled = !editable || !undoHistory.length;
  redoButton.disabled = !editable || !redoHistory.length;
  importButton.disabled = loading;
  updateDatabaseButton();
  refreshButton.textContent = isSnapshot ? "返回当前库" : "刷新";
  refreshButton.disabled = loading || (!host && !isSnapshot);
  tableSearch.disabled = searchScope.disabled = !editable;
  renderTableList();
  if (loading) {
    empty("正在读取数据库结构…");
    return;
  }
  if (!diagram.tables.length) {
    empty("暂无可显示的表");
    return;
  }
  if (!placed.length) {
    empty("点击选择栏中的表，或将表拖入画布栏。");
    return;
  }
  renderCanvas(canvas, {
    diagram: { tables: placed, relations: diagram.relations },
    state,
    overrides: tableLevels(),
    selected: state.selected ?? null,
    onSelect: (id) => {
      state = { ...state, selected: id ?? undefined };
      persist();
    },
    onMove: (id, position, alignedPositions) => {
      edit({
        ...state,
        tablePositions: {
          ...state.tablePositions,
          ...alignedPositions,
          [id]: position,
        },
        selected: id,
      });
    },
    onOverride: (id, level) => {
      const tableLevels = { ...state.tableLevels };
      if (level === null) delete tableLevels[id];
      else tableLevels[id] = level;
      edit({ ...state, tableLevels });
    },
    onLink: (source, target) => {
      const relation = addManualRelation(diagram, source, target);
      if (!relation) {
        setStatus("该字段关系已存在，或端点无效。");
        return;
      }
      edit({
        ...state,
        manualRelations: [...(state.manualRelations ?? []), relation],
      });
      setStatus("已添加手动关系");
    },
    onUnlink: (id) => {
      if (state.manualRelations?.some((relation) => relation.id === id)) {
        edit({
          ...state,
          manualRelations: state.manualRelations.filter(
            (relation) => relation.id !== id,
          ),
        });
        setStatus("已删除手动关系");
      } else {
        edit({
          ...state,
          hiddenRelationIds: [...(state.hiddenRelationIds ?? []), id],
        });
        setStatus("已从画布移除外键连线");
      }
    },
  });
}
async function open(next: HostContext) {
  const token = ++generation;
  clearHistory();
  context = next ?? {};
  const connectionId = context.connectionId ?? context.id;
  key = undefined;
  loading = true;
  draggedTable = undefined;
  if (snapshotDatabase !== undefined) {
    workspace.style.setProperty("--outline-width", liveSidebar.width);
    tableSearch.value = liveSidebar.search;
    searchScope.value = liveSidebar.scope;
    snapshotDatabase = undefined;
    liveLayout = false;
  }
  baseDiagram = { tables: [], relations: [] };
  importedDiagrams = new Map();
  state = defaultState();
  updateDiagram();
  databaseDialog.close();
  dialog.close();
  render();
  setStatus("正在读取结构");
  try {
    if (!host || !connectionId)
      throw new Error("请连接数据库后，从连接或表右键菜单打开 ER X");
    await saves;
    const nextKey = await stateKey({
      connectionId,
      database: context.database,
      schema: context.schema,
    });
    const nextDiagram = await loadDiagram(host, context);
    if (token !== generation) return;
    let saved: ViewState;
    try {
      saved = await loadState(host.storage, nextKey);
    } catch (error) {
      if (token !== generation) return;
      throw new Error("无法恢复视图状态：" + String(error));
    }
    if (token !== generation) return;
    const catalogs = new Map<string, Diagram>();
    const failed: string[] = [];
    for (const name of saved.importedDatabases ?? []) {
      try {
        catalogs.set(name, await loadDiagram(host, next, name));
      } catch (error) {
        failed.push(name + "（" + String(error) + "）");
      }
      if (token !== generation) return;
    }
    baseDiagram = nextDiagram;
    importedDiagrams = catalogs;
    key = nextKey;
    state = saved;
    updateDiagram();
    state = retainCanvasTables(saved);
    loading = false;
    render();
    setStatus(
      failed.length
        ? "无法读取导入库：" + failed.join("、")
        : diagram.tables.length +
            " 张表 · " +
            diagram.relations.length +
            " 条关系",
      failed.length > 0,
    );
    persist();
  } catch (error) {
    if (token !== generation) return;
    loading = false;
    render();
    setStatus(String(error), true);
  }
}
function exportExtension() {
  return layoutOnly.checked ? "json" : "dbml";
}
function renderRecentExports() {
  const suffix = "." + exportExtension();
  recentExport.replaceChildren(new Option("新文件", ""));
  for (const path of recentExports) {
    if (path.toLowerCase().endsWith(suffix))
      recentExport.add(new Option(path, path));
  }
  recentExport.disabled = recentExport.options.length === 1;
}
function renderExport() {
  get("dialog-help").textContent = layoutOnly.checked
    ? "保存为 JSON。在对应的数据库和 schema 中引入时重新读取字段和外键。"
    : "保存包含表结构的 DBML 文件，或复制以下内容。";
  const { placed } = partitionTables(diagram.tables, state.canvasTableIds);
  const { cards } = layoutDiagram(
    { tables: placed, relations: diagram.relations },
    state,
    tableLevels(),
  );
  const tablePositions = { ...state.tablePositions };
  if (cards.every(({ x, y }) => x <= MAX_POSITION && y <= MAX_POSITION)) {
    for (const { table, x, y } of cards) tablePositions[table.id] = { x, y };
  }
  const view = {
    database: currentDatabase(),
    state: { ...state, tablePositions },
    viewport: {
      left: canvas.scrollLeft,
      top: canvas.scrollTop,
      outlineWidth: outline.offsetWidth,
      outlineTop: tableList.scrollTop,
      search: tableSearch.value,
      searchScope: currentSearchScope(),
    },
  };
  json.value = layoutOnly.checked
    ? serializeLayoutFile({ ...view, schema: context.schema ?? "" })
    : serializeCanvasFile({
        ...view,
        diagram: {
          tables: diagram.tables,
          relations: [baseDiagram, ...importedDiagrams.values()].flatMap(
            (catalog) => catalog.relations,
          ),
        },
      });
  renderRecentExports();
}
layoutOnly.onchange = renderExport;
function showDialog(mode: "export" | "import") {
  const exporting = mode === "export";
  get("dialog-title").textContent = exporting ? "保存画布" : "引入画布";
  get("dialog-error").textContent = "";
  get("export-options").hidden =
    !exporting ||
    (!key && !liveLayout) ||
    (snapshotDatabase !== undefined && !liveLayout);
  layoutOnly.checked = exporting && liveLayout;
  json.readOnly = apply.hidden = file.hidden = exporting;
  download.hidden = !exporting || !host?.saveFile;
  get("recent-export-row").hidden = download.hidden;
  copy.hidden = !exporting || !host?.copy;
  if (exporting) {
    renderExport();
    if (host?.saveFile && !recentExportsReady) {
      recentExportsReady = host.storage
        .get(recentExportKey)
        .then((value) => {
          if (Array.isArray(value))
            recentExports = value
              .filter(
                (path): path is string =>
                  typeof path === "string" && path.length > 0,
              )
              .slice(0, 5);
          if (dialog.open && json.readOnly) renderRecentExports();
        })
        .catch(() => {
          recentExportsReady = undefined;
        });
    }
  } else {
    get("dialog-help").textContent =
      "选择 ER X 保存的 DBML 或 JSON 文件，也可以粘贴文件内容。";
    json.value = "";
  }
  file.value = "";
  dialog.showModal();
  json.focus();
  if (exporting) json.select();
}
download.onclick = async () => {
  if (!host?.saveFile) return;
  const token = generation;
  const extension = exportExtension();
  const fileName =
    recentExport.value.split(/[\\/]/).pop() || `er-x-canvas.${extension}`;
  download.disabled =
    close.disabled =
    layoutOnly.disabled =
    recentExport.disabled =
      true;
  get("dialog-error").textContent = "";
  try {
    const saved = await host.saveFile(
      {
        fileName,
        contentType:
          extension === "json"
            ? "application/json"
            : "text/plain;charset=utf-8",
      },
      new TextEncoder().encode(json.value),
    );
    if (saved) {
      await recentExportsReady;
      recentExports = [
        saved.path,
        ...recentExports.filter((path) => path !== saved.path),
      ].slice(0, 5);
      if (token === generation) {
        dialog.close();
        setStatus("已保存画布：" + saved.path);
      }
      try {
        await host.storage.set(recentExportKey, recentExports);
      } catch {
        if (token === generation)
          setStatus(
            "已保存画布：" + saved.path + "。无法持久保存最近导出记录。",
            true,
          );
      }
    }
  } catch (error) {
    if (token === generation && dialog.open)
      get("dialog-error").textContent = String(error);
  } finally {
    download.disabled = close.disabled = layoutOnly.disabled = false;
    recentExport.disabled = recentExport.options.length === 1;
  }
};
copy.onclick = async () => {
  try {
    await host?.copy?.(json.value);
    setStatus("已复制画布文件内容");
  } catch (error) {
    get("dialog-error").textContent = String(error);
  }
};
file.onchange = async () => {
  const selectedFile = file.files?.[0];
  if (!selectedFile) return;
  try {
    apply.disabled = true;
    const contents = await selectedFile.text();
    if (dialog.open && file.files?.[0] === selectedFile) json.value = contents;
  } catch (error) {
    get("dialog-error").textContent = String(error);
  } finally {
    if (file.files?.[0] === selectedFile) apply.disabled = false;
  }
};
close.onclick = () => dialog.close();
dialog.oncancel = (event) => {
  if (close.disabled) event.preventDefault();
};
apply.onclick = async () => {
  const token = generation;
  apply.disabled = close.disabled = file.disabled = true;
  try {
    const snapshot = parseCanvasFile(json.value);
    const raw = snapshot ? undefined : JSON.parse(json.value);
    const layout = parseLayoutFile(raw);
    const view = snapshot ?? layout;
    if (view) {
      let base: Diagram = { tables: [], relations: [] };
      const catalogs = new Map<string, Diagram>();
      if (layout) {
        if (
          !host ||
          !key ||
          layout.database !== liveDatabase() ||
          layout.schema !== (context.schema ?? "")
        ) {
          throw new Error("请从布局对应的数据库和 schema 打开 ER X 后再引入");
        }
        const source = context;
        base = await loadDiagram(host, source);
        if (token !== generation || !dialog.open) return;
        for (const name of layout.state.importedDatabases ?? []) {
          if (name === source.database)
            throw new Error("导入库与默认库同名：" + name);
          catalogs.set(name, await loadDiagram(host, source, name));
          if (token !== generation || !dialog.open) return;
        }
      } else if (snapshot) {
        const catalogByTable = new Map<string, Diagram>();
        for (const table of snapshot.diagram.tables) {
          let catalog = base;
          if (table.database) {
            catalog = catalogs.get(table.database) ?? {
              tables: [],
              relations: [],
            };
            catalogs.set(table.database, catalog);
          }
          catalog.tables.push(table);
          catalogByTable.set(table.id, catalog);
        }
        for (const relation of snapshot.diagram.relations) {
          (catalogByTable.get(relation.sourceTable) ?? base).relations.push(
            relation,
          );
        }
      }
      if (snapshotDatabase === undefined) {
        liveSidebar = {
          width: workspace.style.getPropertyValue("--outline-width"),
          search: tableSearch.value,
          scope: searchScope.value,
        };
      }
      snapshotDatabase = view.database;
      liveLayout = Boolean(layout);
      clearHistory();
      baseDiagram = base;
      importedDiagrams = catalogs;
      state = layout ? retainCanvasTables(view.state) : view.state;
      updateDiagram();
      resizeOutline(view.viewport.outlineWidth);
      tableSearch.value = view.viewport.search;
      searchScope.value = view.viewport.searchScope;
      render();
      canvas.scrollTo(view.viewport.left, view.viewport.top);
      tableList.scrollTop = view.viewport.outlineTop;
      dialog.close();
      setStatus("已引入保存的画布");
      return;
    }
    if (!host || !key || snapshotDatabase !== undefined)
      throw new Error("请在当前库的视图中引入旧版状态 JSON");
    const imported = parseState(raw);
    const catalogs = new Map<string, Diagram>();
    for (const name of imported.importedDatabases ?? []) {
      if (name === context.database)
        throw new Error("导入库与默认库同名：" + name);
      const catalog =
        importedDiagrams.get(name) ?? (await loadDiagram(host, context, name));
      if (token !== generation || !dialog.open) return;
      catalogs.set(name, catalog);
    }
    edit(retainCanvasTables(imported, catalogs), catalogs);
    dialog.close();
    setStatus("已导入状态");
  } catch (error) {
    if (token === generation) get("dialog-error").textContent = String(error);
  } finally {
    apply.disabled = close.disabled = file.disabled = false;
  }
};
function canImportDatabase() {
  return (
    Boolean(key) &&
    snapshotDatabase === undefined &&
    context.dbType?.toLowerCase() !== "sqlite"
  );
}
function updateDatabaseButton() {
  const hasImports = Boolean(state.importedDatabases?.length);
  importDatabaseButton.textContent = hasImports ? "管理库" : "导入库";
  importDatabaseButton.disabled =
    loading || databaseApply.disabled || (!hasImports && !canImportDatabase());
}
function renderImportedDatabases() {
  importedDatabasesList.replaceChildren();
  for (const name of state.importedDatabases ?? []) {
    const item = document.createElement("li");
    const remove = button("移除", () => {
      if (databaseApply.disabled) return;
      const placed = new Set(state.canvasTableIds);
      if (
        diagram.tables.some(
          (table) => table.database === name && placed.has(table.id),
        )
      ) {
        databaseError.textContent =
          "请先将 " + name + " 的所有表移回选择栏，再移除该库。";
        return;
      }
      const catalogs = new Map(importedDiagrams);
      catalogs.delete(name);
      const next = {
        ...state,
        importedDatabases: state.importedDatabases?.filter(
          (database) => database !== name,
        ),
      };
      edit(retainCanvasTables(next, catalogs), catalogs);
      databaseError.textContent = "";
      renderImportedDatabases();
      databaseClose.focus();
      setStatus("已移除 " + name);
    });
    remove.type = "button";
    remove.setAttribute("aria-label", "移除 " + name);
    const label = document.createElement("span");
    label.textContent = name;
    item.append(label, remove);
    importedDatabasesList.append(item);
  }
}
importDatabaseButton.onclick = () => {
  const allowImport = canImportDatabase();
  get("database-entry").hidden = databaseApply.hidden = !allowImport;
  databaseName.value = "";
  databaseError.textContent = "";
  renderImportedDatabases();
  databaseDialog.showModal();
  (allowImport ? databaseName : databaseClose).focus();
};
databaseClose.onclick = () => databaseDialog.close();
databaseDialog.oncancel = (event) => {
  if (databaseApply.disabled) event.preventDefault();
};
get<HTMLFormElement>("database-form").onsubmit = async (event) => {
  event.preventDefault();
  if (!host || !canImportDatabase() || databaseApply.disabled) return;
  const name = databaseName.value.trim();
  if (!name || name === context.database || importedDiagrams.has(name)) {
    databaseError.textContent = !name
      ? "请输入数据库名"
      : "该数据库已在当前视图中";
    return;
  }
  const token = generation;
  databaseName.disabled =
    databaseClose.disabled =
    databaseApply.disabled =
      true;
  databaseError.textContent = "正在读取结构…";
  try {
    const catalog = await loadDiagram(host, context, name);
    if (token !== generation || !databaseDialog.open) return;
    const catalogs = new Map(importedDiagrams).set(name, catalog);
    const next = {
      ...state,
      importedDatabases: [
        ...new Set([...(state.importedDatabases ?? []), name]),
      ],
    };
    databaseDialog.close();
    edit(retainCanvasTables(next, catalogs), catalogs);
    setStatus("已导入 " + name + " · " + catalog.tables.length + " 张表");
  } catch (error) {
    if (token === generation && databaseDialog.open)
      databaseError.textContent = String(error);
  } finally {
    databaseName.disabled =
      databaseClose.disabled =
      databaseApply.disabled =
        false;
    updateDatabaseButton();
  }
};
tableSearch.oninput = renderTableList;
searchScope.onchange = renderTableList;
function resizeOutline(width: number) {
  workspace.style.setProperty("--outline-width", width + "px");
}
splitter.onpointerdown = (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  const offset = event.clientX - outline.getBoundingClientRect().right;
  splitter.setPointerCapture(event.pointerId);
  splitter.onpointermove = (move) => {
    if (move.pointerId !== event.pointerId) return;
    const width =
      move.clientX - workspace.getBoundingClientRect().left - offset;
    resizeOutline(width);
  };
};
splitter.onlostpointercapture = () => {
  splitter.onpointermove = null;
};
splitter.onkeydown = (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  resizeOutline(outline.offsetWidth + (event.key === "ArrowLeft" ? -16 : 16));
};
canvas.ondragover = (event) => {
  if (!draggedTable || !event.dataTransfer?.types.includes(tableDragType))
    return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
};
canvas.ondrop = (event) => {
  const id = event.dataTransfer?.getData(tableDragType);
  if (!id || id !== draggedTable) return;
  event.preventDefault();
  draggedTable = undefined;
  const bounds = canvas.getBoundingClientRect();
  addTable(id, {
    x: Math.min(
      MAX_POSITION,
      Math.max(0, event.clientX - bounds.left + canvas.scrollLeft),
    ),
    y: Math.min(
      MAX_POSITION,
      Math.max(0, event.clientY - bounds.top + canvas.scrollTop),
    ),
  });
};
refreshButton.onclick = () => void open(context);
exportButton.onclick = () => showDialog("export");
importButton.onclick = () => showDialog("import");
undoButton.onclick = () => traverseHistory(false);
redoButton.onclick = () => traverseHistory(true);
organizeButton.onclick = () => {
  const { placed } = partitionTables(diagram.tables, state.canvasTableIds);
  const arranged = organizedTablePositions(
    { tables: placed, relations: diagram.relations },
    state,
    tableLevels(),
  );
  const entries = Object.entries(arranged);
  if (entries.some(([, { x, y }]) => x > MAX_POSITION || y > MAX_POSITION)) {
    setStatus("整理后的布局超出画布坐标范围", true);
    return;
  }
  if (
    entries.some(([id, { x, y }]) => {
      const previous = state.tablePositions[id];
      return previous?.x !== x || previous.y !== y;
    })
  ) {
    edit({
      ...state,
      tablePositions: { ...state.tablePositions, ...arranged },
    });
  }
  canvas.scrollTo(0, 0);
};
window.addEventListener("keydown", (event) => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    loading ||
    dialog.open ||
    databaseDialog.open ||
    (event.target instanceof Element &&
      event.target.closest("input, textarea, select, [contenteditable]"))
  )
    return;
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (command && !event.altKey && (key === "z" || key === "y")) {
    event.preventDefault();
    traverseHistory(key === "y" || event.shiftKey);
  } else if (
    !command &&
    !event.altKey &&
    event.key === "Delete" &&
    state.selected
  ) {
    if (!diagram.tables.some((table) => table.id === state.selected)) return;
    event.preventDefault();
    removeTable(state.selected);
  }
});
render();
if (host) {
  host.ready
    .then((initial) => {
      void open(initial);
      host.onContext((next) => {
        void open(next);
      });
    })
    .catch((error) => setStatus(String(error), true));
} else setStatus("请在 DBX 工作台中打开插件", true);
