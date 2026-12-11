import {
  isRelation,
  parseState,
  type Column,
  type Diagram,
  type SearchScope,
  type Table,
  type ViewState,
} from "./domain.ts";

interface CanvasView {
  database: string;
  state: ViewState;
  viewport: {
    left: number;
    top: number;
    outlineWidth: number;
    outlineTop: number;
    search: string;
    searchScope: SearchScope;
  };
}

export interface CanvasFile extends CanvasView {
  diagram: Diagram;
}

export interface LayoutFile extends CanvasView {
  schema: string;
}

const marker = "// ER X Canvas v1 ";
const layoutFormat = "er-x-layout-v1";
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isColumn(value: unknown): value is Column {
  return (
    record(value) &&
    typeof value.name === "string" &&
    typeof value.type === "string" &&
    typeof value.nullable === "boolean" &&
    typeof value.primaryKey === "boolean" &&
    typeof value.foreignKey === "boolean" &&
    (value.unique === undefined || typeof value.unique === "boolean") &&
    (value.comment === undefined || typeof value.comment === "string") &&
    (value.defaultValue === undefined || typeof value.defaultValue === "string")
  );
}

function isTable(value: unknown): value is Table {
  return (
    record(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.schema === "string" &&
    typeof value.comment === "string" &&
    (value.database === undefined || typeof value.database === "string") &&
    Array.isArray(value.columns) &&
    value.columns.every(isColumn)
  );
}

export function parseCanvasFile(text: string): CanvasFile | undefined {
  const header = text.split(/\r?\n/, 1)[0].trimStart();
  if (!header.startsWith("// ER X Canvas ")) return;
  if (!header.startsWith(marker)) throw new Error("不支持的 ER X 画布文件版本");
  const value: unknown = JSON.parse(header.slice(marker.length));
  if (
    !record(value) ||
    typeof value.database !== "string" ||
    !record(value.diagram) ||
    !Array.isArray(value.diagram.tables) ||
    !value.diagram.tables.every(isTable) ||
    !Array.isArray(value.diagram.relations) ||
    !value.diagram.relations.every(isRelation)
  )
    throw new Error("无效的 ER X 画布快照");
  return {
    database: value.database,
    diagram: {
      tables: value.diagram.tables,
      relations: value.diagram.relations,
    },
    state: parseState(value.state),
    viewport: parseViewport(value.viewport),
  };
}

export function serializeLayoutFile({
  database,
  schema,
  state,
  viewport,
}: LayoutFile): string {
  return (
    JSON.stringify(
      { format: layoutFormat, database, schema, state, viewport },
      null,
      2,
    ) + "\n"
  );
}

export function parseLayoutFile(value: unknown): LayoutFile | undefined {
  if (
    !record(value) ||
    typeof value.format !== "string" ||
    !value.format.startsWith("er-x-layout-")
  )
    return;
  if (value.format !== layoutFormat)
    throw new Error("不支持的 ER X 画布布局版本");
  if (typeof value.database !== "string" || typeof value.schema !== "string") {
    throw new Error("无效的 ER X 画布布局");
  }
  return {
    database: value.database,
    schema: value.schema,
    state: parseState(value.state),
    viewport: parseViewport(value.viewport),
  };
}

function parseViewport(value: unknown): CanvasView["viewport"] {
  if (!record(value)) throw new Error("无效的画布视口");
  const { left, top, outlineWidth, outlineTop, search, searchScope } = value;
  const isCoordinate = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (
    !isCoordinate(left) ||
    !isCoordinate(top) ||
    !isCoordinate(outlineWidth) ||
    !isCoordinate(outlineTop) ||
    typeof search !== "string" ||
    (searchScope !== "all" &&
      searchScope !== "table" &&
      searchScope !== "column")
  ) {
    throw new Error("无效的画布视口");
  }
  return { left, top, outlineWidth, outlineTop, search, searchScope };
}

function identifier(name: string, used: Set<string>): string {
  const base = name.replace(/["\\\x00-\x1f]/g, "_") || "_";
  let id = base;
  for (let index = 2; used.has(id.toLowerCase()); index++)
    id = base + "_" + index;
  used.add(id.toLowerCase());
  return '"' + id + '"';
}

export function serializeCanvasFile(file: CanvasFile): string {
  const { diagram, state } = file;
  const placed = new Set(state.canvasTableIds);
  const usedNamespaces = new Set<string>();
  const namespaces = new Map<string, { name: string; tables: Set<string> }>();
  const names = new Map<string, string>();
  const fields = new Map<string, Map<string, string>>();
  const lines = [marker + JSON.stringify(file), ""];
  for (const table of diagram.tables) {
    if (!placed.has(table.id)) continue;
    const scope = JSON.stringify([table.database ?? "", table.schema]);
    let namespace = namespaces.get(scope);
    if (!namespace) {
      const label = [
        ...new Set([table.database, table.schema].filter(Boolean)),
      ].join("_");
      namespace = {
        name: identifier(label || "public", usedNamespaces),
        tables: new Set(),
      };
      namespaces.set(scope, namespace);
    }
    const name =
      namespace.name + "." + identifier(table.name, namespace.tables);
    names.set(table.id, name);
    const usedColumns = new Set<string>();
    const columns = new Map<string, string>();
    fields.set(table.id, columns);
    lines.push("Table " + name + " {");
    const primary = table.columns.filter((column) => column.primaryKey);
    for (const column of table.columns) {
      const field = identifier(column.name, usedColumns);
      columns.set(column.name, field);
      const type =
        column.type.replace(/["\\\x00-\x1f]/g, " ").trim() || "unknown";
      const flags = [
        primary.length === 1 && column.primaryKey ? "pk" : "",
        column.unique ? "unique" : "",
        !column.nullable ? "not null" : "",
      ].filter(Boolean);
      lines.push(
        "  " +
          field +
          ' "' +
          type +
          '"' +
          (flags.length ? " [" + flags.join(", ") + "]" : ""),
      );
    }
    if (primary.length > 1) {
      const key = primary.map((column) => columns.get(column.name)).join(", ");
      lines.push("  indexes {", "    (" + key + ") [pk]", "  }");
    }
    lines.push("}", "");
  }
  const seen = new Set<string>();
  const hidden = new Set(state.hiddenRelationIds);
  for (const relation of [
    ...diagram.relations,
    ...(state.manualRelations ?? []),
  ]) {
    if (hidden.has(relation.id)) continue;
    const source = fields.get(relation.sourceTable)?.get(relation.sourceColumn);
    const target = fields.get(relation.targetTable)?.get(relation.targetColumn);
    if (!source || !target) continue;
    const from = names.get(relation.sourceTable) + "." + source;
    const to = names.get(relation.targetTable) + "." + target;
    const pair = JSON.stringify([from, to].sort());
    if (seen.has(pair)) continue;
    seen.add(pair);
    lines.push("Ref: " + from + " > " + to);
  }
  return lines.join("\n") + "\n";
}
