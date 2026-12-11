import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
export type DetailLevel = "compact" | "keys" | "full";
export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  foreignKey: boolean;
  unique?: boolean;
  defaultValue?: string;
  comment?: string;
}
export interface Table {
  id: string;
  database?: string;
  schema: string;
  name: string;
  comment: string;
  columns: Column[];
}
export interface Relation {
  id: string;
  sourceTable: string;
  sourceColumn: string;
  targetTable: string;
  targetColumn: string;
  label: string;
}
export interface Diagram {
  tables: Table[];
  relations: Relation[];
}
export interface FlowNote {
  id: string;
  target: { kind: "table" | "relation"; id: string };
  text: string;
}
export interface Position {
  x: number;
  y: number;
}
export const MAX_POSITION = 1_000_000;
export interface ViewState {
  version: 2;
  importedDatabases?: string[];
  detailLevel: DetailLevel;
  canvasTableIds: string[];
  tablePositions: Record<string, Position>;
  flowNotes: FlowNote[];
  manualRelations?: Relation[];
  hiddenRelationIds?: string[];
  tableLevels?: Record<string, DetailLevel>;
  selected?: string;
}
export interface Storage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
}

export const levels: DetailLevel[] = ["compact", "keys", "full"];
export const defaultState = (): ViewState => ({
  version: 2,
  detailLevel: "keys",
  canvasTableIds: [],
  tablePositions: {},
  flowNotes: [],
});
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const isLevel = (value: unknown): value is DetailLevel =>
  levels.some((level) => level === value);
function isNote(value: unknown): value is FlowNote {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.text === "string" &&
    isRecord(value.target) &&
    (value.target.kind === "table" || value.target.kind === "relation") &&
    typeof value.target.id === "string"
  );
}
export function isRelation(value: unknown): value is Relation {
  return (
    isRecord(value) &&
    [
      "id",
      "sourceTable",
      "sourceColumn",
      "targetTable",
      "targetColumn",
      "label",
    ].every((key) => typeof value[key] === "string")
  );
}

export function addManualRelation(
  diagram: Diagram,
  source: { table: string; column: string },
  target: { table: string; column: string },
): Relation | undefined {
  const matches = (end: typeof source) =>
    diagram.tables.some(
      (table) =>
        table.id === end.table &&
        table.columns.some((column) => column.name === end.column),
    );
  if (!matches(source) || !matches(target)) return;
  if (source.table === target.table && source.column === target.column) return;
  if (
    diagram.relations.some(
      (relation) =>
        relation.sourceTable === source.table &&
        relation.sourceColumn === source.column &&
        relation.targetTable === target.table &&
        relation.targetColumn === target.column,
    )
  )
    return;
  return {
    id: JSON.stringify([
      "manual",
      source.table,
      source.column,
      target.table,
      target.column,
    ]),
    sourceTable: source.table,
    sourceColumn: source.column,
    targetTable: target.table,
    targetColumn: target.column,
    label: "手动关系",
  };
}
export function parseState(raw: unknown): ViewState {
  if (
    !isRecord(raw) ||
    (raw.version !== 1 && raw.version !== 2) ||
    !isLevel(raw.detailLevel) ||
    !Array.isArray(raw.flowNotes) ||
    !raw.flowNotes.every(isNote)
  ) {
    throw new Error("无效的 ER X 状态 JSON");
  }
  const ids: unknown = raw.version === 1 ? [] : raw.canvasTableIds;
  if (
    !Array.isArray(ids) ||
    !ids.every((id): id is string => typeof id === "string")
  ) {
    throw new Error("无效的画布表列表");
  }
  const positions = raw.version === 2 ? raw.tablePositions : undefined;
  const databases = raw.version === 2 ? raw.importedDatabases : undefined;
  if (
    databases !== undefined &&
    (!Array.isArray(databases) ||
      !databases.every((name) => typeof name === "string" && name.trim()))
  ) {
    throw new Error("无效的导入库列表");
  }
  if (positions !== undefined && !isRecord(positions)) {
    throw new Error("无效的画布表位置");
  }
  const { manualRelations, hiddenRelationIds, tableLevels, selected } = raw;
  if (
    manualRelations !== undefined &&
    (!Array.isArray(manualRelations) || !manualRelations.every(isRelation))
  ) {
    throw new Error("无效的手动关系");
  }
  if (
    hiddenRelationIds !== undefined &&
    (!Array.isArray(hiddenRelationIds) ||
      !hiddenRelationIds.every((id) => typeof id === "string"))
  ) {
    throw new Error("无效的已隐藏关系列表");
  }
  if (
    tableLevels !== undefined &&
    (!isRecord(tableLevels) || !Object.values(tableLevels).every(isLevel))
  ) {
    throw new Error("无效的局部粒度");
  }
  if (selected !== undefined && typeof selected !== "string") {
    throw new Error("无效的选中表");
  }
  const tablePositions: [string, Position][] = [];
  for (const id of new Set(ids)) {
    if (!positions || !Object.hasOwn(positions, id)) continue;
    const point = positions[id];
    if (
      !isRecord(point) ||
      typeof point.x !== "number" ||
      typeof point.y !== "number" ||
      !(point.x >= 0 && point.x <= MAX_POSITION) ||
      !(point.y >= 0 && point.y <= MAX_POSITION)
    ) {
      throw new Error("无效的画布表位置");
    }
    tablePositions.push([id, { x: point.x, y: point.y }]);
  }
  return {
    version: 2,
    ...(databases?.length
      ? {
          importedDatabases: [...new Set(databases.map((name) => name.trim()))],
        }
      : {}),
    detailLevel: raw.detailLevel,
    canvasTableIds: [...new Set(ids)],
    tablePositions: Object.fromEntries(tablePositions),
    flowNotes: raw.flowNotes,
    ...(manualRelations?.length ? { manualRelations } : {}),
    ...(hiddenRelationIds?.length
      ? { hiddenRelationIds: [...new Set(hiddenRelationIds)] }
      : {}),
    ...(tableLevels
      ? {
          tableLevels: Object.fromEntries(
            Object.entries(tableLevels).filter(([id]) => ids.includes(id)),
          ) as Record<string, DetailLevel>,
        }
      : {}),
    ...(selected !== undefined && ids.includes(selected) ? { selected } : {}),
  };
}
export type SearchScope = "all" | "table" | "column";

export const tableLabel = (table: Table): string =>
  table.database ? table.database + "." + table.name : table.name;

export const qualifiedTableLabel = (table: Table): string =>
  [...new Set([table.database, table.schema].filter(Boolean)), table.name].join(
    ".",
  );

export function partitionTables(tables: Table[], canvasTableIds: string[]) {
  const available = new Map(tables.map((table) => [table.id, table]));
  const placed: Table[] = [];
  for (const id of canvasTableIds) {
    const table = available.get(id);
    if (!table) continue;
    placed.push(table);
    available.delete(id);
  }
  return { placed, available: [...available.values()] };
}

export function filterTables(
  tables: Table[],
  query: string,
  scope: SearchScope,
) {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return tables;
  return tables.filter((table) => {
    const name = tableLabel(table).toLowerCase();
    const qualifiedName = qualifiedTableLabel(table).toLowerCase();
    return (
      (scope !== "column" &&
        (name.includes(keyword) ||
          (keyword.includes(".") && qualifiedName.includes(keyword)))) ||
      (scope !== "table" &&
        table.columns.some((column) =>
          column.name.toLowerCase().includes(keyword),
        ))
    );
  });
}

export function visibleColumns(
  table: Table,
  relations: Relation[],
  level: DetailLevel,
): Column[] {
  if (level === "compact") return [];
  if (level === "full") return table.columns;
  const linked = new Set<string>();
  for (const relation of relations) {
    if (relation.sourceTable === table.id) linked.add(relation.sourceColumn);
    if (relation.targetTable === table.id) linked.add(relation.targetColumn);
  }
  return table.columns.filter((col) => col.primaryKey || linked.has(col.name));
}
export async function stateKey(scope: {
  connectionId: string;
  database?: string;
  schema?: string;
}): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      scope.connectionId,
      scope.database ?? "",
      scope.schema ?? "",
    ]),
  );
  const digest = sha256(bytes);
  return "er-x:" + bytesToHex(digest);
}
export function notesFor(
  state: ViewState,
  kind: FlowNote["target"]["kind"],
  id: string,
): FlowNote[] {
  return state.flowNotes.filter(
    (note) => note.target.kind === kind && note.target.id === id,
  );
}
export const serializeState = (state: ViewState): string =>
  JSON.stringify(state, null, 2);
export async function loadState(
  storage: Storage,
  key: string,
): Promise<ViewState> {
  const value = await storage.get(key);
  return value == null ? defaultState() : parseState(value);
}
export async function saveState(
  storage: Storage,
  key: string,
  state: ViewState,
): Promise<void> {
  await storage.set(key, state);
}
