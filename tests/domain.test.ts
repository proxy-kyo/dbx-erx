import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultState,
  parseState,
  serializeState,
  partitionTables,
  filterTables,
  visibleColumns,
  notesFor,
  loadState,
  saveState,
  stateKey,
  tableLabel,
} from "../src/domain.ts";
import { normalizeCatalog, loadDiagram, tableId } from "../src/metadata.ts";
const diagram = normalizeCatalog(
  [
    ["public", "users", "用户", "id", "int", "NO", "PRI", null, ""],
    ["public", "users", "用户", "nickname", "text", "YES", "", null, ""],
    ["public", "posts", "帖子", "owner", "int", "NO", "", null, ""],
    ["public", "posts", "帖子", "content", "text", "YES", "", null, ""],
  ],
  [["public", "posts", "owner", "public", "users", "id", "fk_owner"]],
);
test("three detail levels and relationship keys", () => {
  const users = diagram.tables[0],
    posts = diagram.tables[1];
  assert.deepEqual(visibleColumns(users, diagram.relations, "compact"), []);
  assert.deepEqual(
    visibleColumns(users, diagram.relations, "keys").map((c) => c.name),
    ["id"],
  );
  assert.deepEqual(
    visibleColumns(posts, diagram.relations, "keys").map((c) => c.name),
    ["owner"],
  );
  assert.deepEqual(
    visibleColumns(users, diagram.relations, "full").map((c) => c.name),
    ["id", "nickname"],
  );
});
test("tables appear in exactly one place and return to the available list", () => {
  const [users, posts] = diagram.tables;
  assert.deepEqual(
    partitionTables(diagram.tables, defaultState().canvasTableIds),
    { placed: [], available: [users, posts] },
  );
  assert.deepEqual(
    partitionTables(diagram.tables, [posts.id, posts.id, "deleted"]),
    { placed: [posts], available: [users] },
  );
  assert.deepEqual(partitionTables(diagram.tables, [posts.id, users.id]), {
    placed: [posts, users],
    available: [],
  });
  assert.deepEqual(partitionTables(diagram.tables, [users.id]), {
    placed: [users],
    available: [posts],
  });
});

test("keys do not include unlinked fields based on their names", () => {
  const names = ["id", "account_id", "owner_ID"];
  const [table] = normalizeCatalog(
    names.map((name) => [
      "public",
      "events",
      "",
      name,
      "text",
      "YES",
      "",
      null,
      "",
    ]),
    [],
  ).tables;
  assert.deepEqual(visibleColumns(table, [], "keys"), []);
});

test("available tables filter immediately by table name or column name", () => {
  const [users, posts] = diagram.tables;
  assert.deepEqual(filterTables(diagram.tables, "  U ", "all"), [users]);
  assert.deepEqual(filterTables(diagram.tables, "u", "table"), [users]);
  assert.deepEqual(filterTables(diagram.tables, "u", "column"), []);
  assert.deepEqual(filterTables(diagram.tables, "o", "column"), [posts]);
  assert.deepEqual(filterTables(diagram.tables, "public.posts", "table"), [
    posts,
  ]);
  const { available } = partitionTables(diagram.tables, [posts.id]);
  assert.deepEqual(filterTables(available, "o", "column"), []);
  assert.deepEqual(filterTables(available, "", "all"), [users]);
});

test("versioned state including notes and persistence round trip", async () => {
  const state = defaultState();
  state.detailLevel = "full";
  state.canvasTableIds = ["table"];
  state.tablePositions = { table: { x: 64, y: 128 } };
  state.flowNotes = [
    { id: "1", target: { kind: "table", id: "table" }, text: "note" },
  ];
  const store = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => store.set(key, value),
  };
  const key = await stateKey({ connectionId: "one", database: "db" });
  assert.notEqual(key, await stateKey({ connectionId: "two", database: "db" }));
  assert.deepEqual(await loadState(storage, key), defaultState());
  await saveState(storage, key, state);
  assert.deepEqual(await loadState(storage, key), state);
  assert.deepEqual(parseState(JSON.parse(serializeState(state))), state);
  assert.equal(notesFor(state, "table", "table")[0].text, "note");
  assert.deepEqual(
    parseState({
      version: 1,
      detailLevel: state.detailLevel,
      tableOrder: ["table"],
      flowNotes: state.flowNotes,
    }),
    {
      ...state,
      canvasTableIds: [],
      tablePositions: {},
    },
  );
  const { tablePositions: _, ...legacy } = state;
  assert.deepEqual(parseState(legacy).tablePositions, {});
  assert.throws(() =>
    parseState({ ...state, tablePositions: { table: { x: -1, y: 0 } } }),
  );
  assert.throws(() => parseState({ ...state, canvasTableIds: [123] }));
  assert.throws(() => parseState({ ...state, version: 3 }));
});
test("catalog normalizes qualified identities and rejects partial results", async () => {
  assert.equal(diagram.relations[0].sourceTable, tableId("public", "posts"));
  assert.equal(diagram.tables[1].columns[0].foreignKey, true);
  await assert.rejects(
    loadDiagram(
      {
        capabilities: { dataApi: true },
        queryData: async () => ({
          dbType: "postgres",
          rows: [],
          truncated: true,
        }),
      },
      { connectionId: "one", dbType: "postgres" },
    ),
    /5000/,
  );
});

test("an imported database keeps table and foreign key identities separate", async () => {
  const rows = [
    ["public", "users", "", "id", "int", "NO", "PRI", null, ""],
    ["public", "posts", "", "owner", "int", "NO", "", null, ""],
  ];
  const relations = [
    ["public", "posts", "owner", "public", "users", "id", "fk_owner"],
  ];
  const imported = await loadDiagram(
    {
      capabilities: { dataApi: true },
      queryData: async ({ database, schema, sql }) => {
        assert.equal(database, "archive");
        assert.equal(schema, undefined);
        return {
          dbType: "postgres",
          rows: sql.includes("WHERE f.contype") ? relations : rows,
          truncated: false,
        };
      },
    },
    {
      connectionId: "one",
      database: "current",
      schema: "private",
      dbType: "postgres",
    },
    "archive",
  );
  const [users, posts] = imported.tables;
  assert.notEqual(users.id, diagram.tables[0].id);
  assert.notEqual(imported.relations[0].id, diagram.relations[0].id);
  assert.equal(imported.relations[0].targetTable, users.id);
  assert.equal(imported.relations[0].sourceTable, posts.id);
  assert.equal(tableLabel(users), "archive.users");
  assert.equal(tableLabel(diagram.tables[0]), "users");
  assert.deepEqual(
    filterTables(
      [...diagram.tables, ...imported.tables],
      "archive.users",
      "table",
    ),
    [users],
  );
  const state = {
    ...defaultState(),
    importedDatabases: ["archive"],
    canvasTableIds: [users.id],
    tablePositions: { [users.id]: { x: 20, y: 30 } },
  };
  assert.deepEqual(parseState(JSON.parse(serializeState(state))), state);
  assert.throws(() => parseState({ ...state, importedDatabases: [123] }));
});
