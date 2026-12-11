import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCanvasFile,
  parseLayoutFile,
  serializeCanvasFile,
  serializeLayoutFile,
} from "../src/canvas-file.ts";
import { layoutDiagram } from "../src/canvas.ts";
import {
  addManualRelation,
  defaultState,
  type Diagram,
} from "../src/domain.ts";
import { normalizeCatalog } from "../src/metadata.ts";

const catalog = normalizeCatalog(
  [
    [
      "public",
      "same table",
      "注释\n第二行",
      "id",
      "integer",
      "NO",
      "PRI",
      null,
      "",
    ],
  ],
  [],
);
const archive = normalizeCatalog(
  [["public", "same table", "", "reference", "integer", "YES", "", null, ""]],
  [],
  undefined,
  "archive",
);
const [source, target] = [archive.tables[0], catalog.tables[0]];
const diagram: Diagram = { tables: [target, source], relations: [] };
const from = { table: source.id, column: "reference" };
const to = { table: target.id, column: "id" };

test("DBML snapshot round trips catalog, database order, coordinates, styles, selection and relations", () => {
  const relation = addManualRelation(diagram, from, to);
  assert.ok(relation);
  const state = {
    ...defaultState(),
    importedDatabases: ["archive", "other"],
    canvasTableIds: [target.id, source.id],
    tablePositions: {
      [source.id]: { x: 70.5, y: 333 },
      [target.id]: { x: 720, y: 16 },
    },
    tableLevels: { [target.id]: "compact" as const },
    selected: target.id,
    manualRelations: [relation],
    flowNotes: [
      {
        id: "note",
        target: { kind: "relation" as const, id: relation.id },
        text: "便笺",
      },
    ],
  };
  const saved = {
    database: "app",
    diagram,
    state,
    viewport: {
      left: 8,
      top: 120,
      outlineWidth: 312,
      outlineTop: 20,
      search: "table",
      searchScope: "table" as const,
    },
  };
  const dbml = serializeCanvasFile(saved);
  assert.match(dbml, /Table "archive_public"\."same table"/);
  assert.match(
    dbml,
    /Ref: "archive_public"\."same table"\."reference" > "public"\."same table"\."id"/,
  );
  const restored = parseCanvasFile(dbml.replaceAll("\n", "\r\n"));
  assert.deepEqual(restored, saved);
  function layout(state: typeof saved.state) {
    return layoutDiagram(
      { ...diagram, relations: state.manualRelations },
      state,
      new Map(Object.entries(state.tableLevels)),
    );
  }
  assert.deepEqual(layout(restored!.state as typeof state), layout(state));
});

test("manual relationships verify both endpoints and reject duplicate and self links", () => {
  const relation = addManualRelation(diagram, from, to);
  assert.ok(relation);
  assert.equal(addManualRelation(diagram, from, from), undefined);
  assert.equal(
    addManualRelation(diagram, from, { ...to, column: "missing" }),
    undefined,
  );
  assert.equal(
    addManualRelation({ ...diagram, relations: [relation] }, from, to),
    undefined,
  );
});

test("DBML captures hidden catalog links without exporting them as visible references", () => {
  const foreignKey = { ...addManualRelation(diagram, from, to)!, id: "fk" };
  const file = {
    database: "app",
    diagram: { ...diagram, relations: [foreignKey] },
    state: { ...defaultState(), canvasTableIds: [source.id, target.id] },
    viewport: {
      left: 0,
      top: 0,
      outlineWidth: 250,
      outlineTop: 0,
      search: "",
      searchScope: "all" as const,
    },
  };
  assert.match(serializeCanvasFile(file), /^Ref:/m);
  const hidden = {
    ...file,
    state: { ...file.state, hiddenRelationIds: ["fk"] },
  };
  const dbml = serializeCanvasFile(hidden);
  assert.doesNotMatch(dbml, /^Ref:/m);
  assert.deepEqual(parseCanvasFile(dbml), hidden);
});

test("canvas file parser distinguishes legacy JSON and validates snapshot payloads", () => {
  assert.equal(parseCanvasFile(JSON.stringify(defaultState())), undefined);
  assert.throws(() => parseCanvasFile("// ER X Canvas v2 {}"), /版本/);
  assert.throws(() => parseCanvasFile("// ER X Canvas v1 {}"), /快照/);
  assert.throws(
    () =>
      parseCanvasFile(
        serializeCanvasFile({
          database: "app",
          diagram,
          state: defaultState(),
          viewport: {
            left: -1,
            top: 0,
            outlineWidth: 300,
            outlineTop: 0,
            search: "",
            searchScope: "all",
          },
        }),
      ),
    /视口/,
  );
});

test("layout files preserve view state without embedding table or column catalogs", () => {
  const state = {
    ...defaultState(),
    canvasTableIds: [target.id, source.id],
    manualRelations: [addManualRelation(diagram, from, to)!],
  };
  const layout = {
    database: "app",
    schema: "public",
    state,
    viewport: {
      left: 8,
      top: 120,
      outlineWidth: 312,
      outlineTop: 20,
      search: "table",
      searchScope: "table" as const,
    },
  };
  const serialized = serializeLayoutFile(layout);
  assert.doesNotMatch(serialized, /"columns"|"comment"|"type"/);
  assert.deepEqual(parseLayoutFile(JSON.parse(serialized)), layout);
  assert.throws(() => parseLayoutFile({ format: "er-x-layout-v2" }), /版本/);
});
