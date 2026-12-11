import test from "node:test";
import assert from "node:assert/strict";
import {
  layoutDiagram,
  organizedTablePositions,
  CARD_WIDTH,
  HEADER_HEIGHT,
  ROW_HEIGHT,
} from "../src/canvas.ts";
import {
  defaultState,
  partitionTables,
  type Diagram,
  type DetailLevel,
} from "../src/domain.ts";
const diagram: Diagram = {
  tables: [
    {
      id: "a",
      schema: "main",
      name: "a",
      comment: "",
      columns: [
        {
          name: "id",
          type: "integer",
          nullable: false,
          primaryKey: true,
          foreignKey: false,
        },
        {
          name: "note",
          type: "text",
          nullable: true,
          primaryKey: false,
          foreignKey: false,
        },
      ],
    },
    {
      id: "b",
      schema: "main",
      name: "b",
      comment: "",
      columns: [
        {
          name: "a_id",
          type: "integer",
          nullable: false,
          primaryKey: false,
          foreignKey: true,
        },
      ],
    },
  ],
  relations: [
    {
      id: "fk",
      sourceTable: "b",
      sourceColumn: "a_id",
      targetTable: "a",
      targetColumn: "id",
      label: "fk",
    },
  ],
};
test("layout follows order and anchors follow visible rows", () => {
  const state = defaultState();
  state.canvasTableIds = ["b", "a"];
  const { placed } = partitionTables(diagram.tables, state.canvasTableIds);
  const canvas = { ...diagram, tables: placed };
  const overrides = new Map<string, DetailLevel>();
  const keys = layoutDiagram(canvas, state, overrides);
  assert.deepEqual(
    keys.cards.map((c) => c.table.id),
    ["b", "a"],
  );
  assert.equal(
    keys.edges[0].sy,
    keys.cards[0].y + HEADER_HEIGHT + ROW_HEIGHT / 2,
  );
  state.detailLevel = "compact";
  const compact = layoutDiagram(canvas, state, overrides);
  assert.equal(compact.cards[0].height, HEADER_HEIGHT);
  assert.equal(compact.edges[0].sy, compact.cards[0].y + HEADER_HEIGHT / 2);
  overrides.set("a", "full");
  const custom = layoutDiagram(canvas, state, overrides);
  assert.equal(custom.cards[1].height, HEADER_HEIGHT + ROW_HEIGHT * 2);
  assert.ok(custom.cards[1].y > custom.cards[0].y + custom.cards[0].height);
  assert.equal(
    custom.edges[0].ty,
    custom.cards[1].y + HEADER_HEIGHT + ROW_HEIGHT / 2,
  );
});

test("links only tables that are both on the canvas", () => {
  const state = defaultState();
  const overrides = new Map<string, DetailLevel>();
  const layout = (ids: string[]) =>
    layoutDiagram(
      { ...diagram, tables: partitionTables(diagram.tables, ids).placed },
      state,
      overrides,
    );
  assert.equal(layout([]).cards.length, 0);
  assert.equal(layout(["b"]).edges.length, 0);
  assert.deepEqual(layout(["b"]).cards[0].columns, []);
  assert.equal(layout(["a", "b"]).edges.length, 1);
  assert.deepEqual(
    layout(["a", "b"]).cards[1].columns.map((column) => column.name),
    ["a_id"],
  );
  assert.equal(layout(["a"]).edges.length, 0);
  assert.deepEqual(
    layout(["a"]).cards[0].columns.map((column) => column.name),
    ["id"],
  );
});

test("both endpoints of a manual link count as keys only while both tables are on the canvas", () => {
  const [a, b] = diagram.tables;
  const manual: Diagram = {
    tables: [a, { ...b, columns: [{ ...a.columns[1], name: "reference" }] }],
    relations: [
      {
        id: "manual",
        label: "手动关系",
        sourceTable: "a",
        sourceColumn: "note",
        targetTable: "b",
        targetColumn: "reference",
      },
    ],
  };
  const columns = (ids: string[]) =>
    layoutDiagram(
      { ...manual, tables: partitionTables(manual.tables, ids).placed },
      defaultState(),
      new Map(),
    ).cards.map((card) => card.columns.map((column) => column.name));
  assert.deepEqual(columns(["a"]), [["id"]]);
  assert.deepEqual(columns(["b"]), [[]]);
  assert.deepEqual(columns(["a", "b"]), [["id", "note"], ["reference"]]);
});

test("cards use saved positions and foreign-key paths reach their moved endpoints", () => {
  const state = defaultState();
  state.tablePositions = { b: { x: 650, y: 480 } };
  const layout = layoutDiagram(diagram, state, new Map());
  const [a, b] = layout.cards;
  const [edge] = layout.edges;
  assert.equal(b.x, 650);
  assert.equal(b.y, 480);
  assert.match(
    edge.path,
    new RegExp(`^M ${b.x} ${edge.sy} .* H ${a.x + CARD_WIDTH}$`),
  );
  assert.equal(edge.sy, b.y + HEADER_HEIGHT + ROW_HEIGHT / 2);
  assert.ok(layout.width > b.x + CARD_WIDTH);
  assert.ok(layout.height > b.y + b.height);
});

test("expanded cards make room below without changing render order or stored coordinates", () => {
  const [a, b] = diagram.tables;
  const canvas: Diagram = {
    ...diagram,
    tables: [b, a, { ...a, id: "c" }, { ...b, id: "d" }],
  };
  const state = {
    ...defaultState(),
    tablePositions: {
      a: { x: 24, y: 24 },
      b: { x: 30, y: 120 },
      c: { x: 60, y: 250 },
      d: { x: 450, y: 120 },
    },
  };
  const expanded = layoutDiagram(canvas, state, new Map([["a", "full"]]));
  assert.deepEqual(
    expanded.cards.map(({ table }) => table.id),
    ["b", "a", "c", "d"],
  );
  assert.deepEqual(
    expanded.cards.map(({ x, y }) => [x, y]),
    [
      [30, 188],
      [24, 24],
      [60, 320],
      [450, 120],
    ],
  );
  assert.equal(expanded.edges[0].sy, 188 + HEADER_HEIGHT + ROW_HEIGHT / 2);
  const collapsed = layoutDiagram(canvas, state, new Map());
  assert.deepEqual(
    collapsed.cards.map(({ y }) => y),
    [120, 24, 250, 120],
  );
});

test("organize puts isolated tables in order on the far left and hubs in the center", () => {
  const tables = [
    "isolated",
    "leaf-one",
    "leaf-two",
    "hub",
    "leaf-three",
    "other",
    "partner",
    "outside",
  ];
  const table = diagram.tables[0];
  const arranged: Diagram = {
    tables: tables.map((id) => ({ ...table, id, name: id })),
    relations: [
      ["leaf-one", "hub"],
      ["hub", "leaf-two"],
      ["hub", "leaf-three"],
      ["other", "partner"],
      ["outside", "unplaced"],
    ].map(([source, target]) => ({
      ...diagram.relations[0],
      id: source + "-" + target,
      sourceTable: source,
      sourceColumn: "id",
      targetTable: target,
      targetColumn: "id",
    })),
  };
  const state = defaultState();
  const overrides = new Map<string, DetailLevel>([["leaf-one", "full"]]);
  const saved = organizedTablePositions(arranged, state, overrides);
  assert.equal(saved.isolated.x, saved.outside.x);
  assert.ok(saved.isolated.y < saved.outside.y);
  assert.ok(saved.isolated.x < saved["leaf-two"].x);
  assert.ok(saved["leaf-two"].x < saved.hub.x);
  assert.ok(saved["leaf-one"].x > saved.hub.x);
  assert.equal(saved["leaf-three"].x, saved["leaf-two"].x);
  assert.equal(saved.other.x, saved.hub.x);
  assert.ok(saved.other.y > saved["leaf-three"].y);
  const placed = { ...state, tablePositions: saved };
  const { cards } = layoutDiagram(arranged, placed, overrides);
  for (const [index, a] of cards.entries()) {
    for (const b of cards.slice(index + 1)) {
      assert.ok(
        a.x + CARD_WIDTH <= b.x ||
          b.x + CARD_WIDTH <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y,
        a.table.id + " overlaps " + b.table.id,
      );
    }
  }
  assert.deepEqual(organizedTablePositions(arranged, placed, overrides), saved);
});
