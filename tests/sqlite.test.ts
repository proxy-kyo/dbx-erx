import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { loadDiagram } from "../src/metadata.ts";

test("SQLite catalogs return real keys, comments fallback and relationships", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE parent(id INTEGER PRIMARY KEY, title TEXT UNIQUE); CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id), body TEXT DEFAULT 'hello')",
    );
    const diagram = await loadDiagram(
      {
        capabilities: { dataApi: true },
        queryData: async ({ sql }) => ({
          dbType: "sqlite",
          rows: db
            .prepare(sql)
            .all()
            .map((row) => Object.values(row)),
          truncated: false,
        }),
      },
      { connectionId: "local", dbType: "sqlite" },
    );
    assert.equal(diagram.tables.length, 2);
    assert.equal(diagram.relations.length, 1);
    assert.equal(diagram.relations[0].sourceColumn, "parent_id");
    assert.equal(diagram.relations[0].targetColumn, "id");
    assert.equal(
      diagram.tables
        .find((t) => t.name === "parent")
        ?.columns.find((c) => c.name === "title")?.unique,
      true,
    );
    assert.equal(
      diagram.tables
        .find((t) => t.name === "child")
        ?.columns.find((c) => c.name === "body")?.defaultValue,
      "'hello'",
    );
  } finally {
    db.close();
  }
});
