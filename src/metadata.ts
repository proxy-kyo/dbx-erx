import type { Diagram, Table, Column, Relation } from "./domain.ts";

export interface HostContext {
  connectionId?: string;
  id?: string;
  dbType?: string;
  database?: string;
  schema?: string;
  table?: string;
  name?: string;
}
export interface QueryHost {
  capabilities: { dataApi?: boolean };
  queryData(request: {
    connectionId: string;
    database?: string;
    schema?: string;
    sql: string;
    maxRows: number;
  }): Promise<{ dbType: string; rows: unknown[][]; truncated: boolean }>;
}
type Catalog = { columns: string; relations: string };
const catalogs: Record<string, Catalog> = {
  mysql: {
    columns: `SELECT c.table_schema, c.table_name, t.table_comment, c.column_name, c.column_type, c.is_nullable, c.column_key, c.column_default, c.column_comment
FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name
WHERE c.table_schema=DATABASE() AND t.table_type='BASE TABLE' ORDER BY c.table_name,c.ordinal_position`,
    relations: `SELECT table_schema,table_name,column_name,referenced_table_schema,referenced_table_name,referenced_column_name,constraint_name
FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND referenced_table_name IS NOT NULL ORDER BY table_name,constraint_name,ordinal_position`,
  },
  postgres: {
    columns: `SELECT n.nspname, c.relname, COALESCE(obj_description(c.oid),''),
a.attname, format_type(a.atttypid,a.atttypmod), CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END,
CASE WHEN EXISTS (SELECT 1 FROM pg_constraint p WHERE p.conrelid=c.oid AND p.contype='p' AND a.attnum=ANY(p.conkey)) THEN 'PRI'
WHEN EXISTS (SELECT 1 FROM pg_constraint p WHERE p.conrelid=c.oid AND p.contype='u' AND cardinality(p.conkey)=1 AND a.attnum=ANY(p.conkey)) THEN 'UNI' ELSE '' END,
pg_get_expr(d.adbin,d.adrelid), COALESCE(col_description(c.oid,a.attnum),'')
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%' AND a.attnum>0 AND NOT a.attisdropped ORDER BY n.nspname,c.relname,a.attnum`,
    relations: `SELECT sn.nspname,s.relname,sa.attname,tn.nspname,t.relname,ta.attname,f.conname
FROM pg_constraint f JOIN pg_class s ON s.oid=f.conrelid JOIN pg_namespace sn ON sn.oid=s.relnamespace
JOIN pg_class t ON t.oid=f.confrelid JOIN pg_namespace tn ON tn.oid=t.relnamespace
JOIN LATERAL unnest(f.conkey,f.confkey) AS k(source_num,target_num) ON true
JOIN pg_attribute sa ON sa.attrelid=s.oid AND sa.attnum=k.source_num JOIN pg_attribute ta ON ta.attrelid=t.oid AND ta.attnum=k.target_num
WHERE f.contype='f' ORDER BY sn.nspname,s.relname,f.conname`,
  },
  sqlite: {
    columns: `SELECT 'main' AS table_schema,m.name AS table_name,'' AS table_comment,p.name AS column_name,p.type AS column_type,CASE WHEN p."notnull" OR p.pk THEN 'NO' ELSE 'YES' END,
CASE WHEN p.pk THEN 'PRI' WHEN EXISTS(SELECT 1 FROM pragma_index_list(m.name) i WHERE i."unique"=1 AND i.partial=0
AND (SELECT count(*) FROM pragma_index_info(i.name))=1 AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) ii WHERE ii.name=p.name)) THEN 'UNI' ELSE '' END AS column_key,p.dflt_value,'' AS column_comment
FROM sqlite_schema m JOIN pragma_table_xinfo(m.name) p WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND p.hidden<>1 ORDER BY m.name,p.cid`,
    relations: `SELECT 'main' AS source_schema,m.name AS source_table,f."from",'main' AS target_schema,f."table",COALESCE(f."to",(SELECT name FROM pragma_table_info(f."table") WHERE pk=f.seq+1)),CAST(f.id AS TEXT)
FROM sqlite_schema m JOIN pragma_foreign_key_list(m.name) f WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name,f.id,f.seq`,
  },
};
catalogs.mariadb = catalogs.mysql;
catalogs.postgresql = catalogs.postgres;
export const tableId = (schema: string, table: string): string =>
  JSON.stringify([schema, table]);
const value = (raw: unknown): string => (raw == null ? "" : String(raw));
export function normalizeCatalog(
  columnRows: unknown[][],
  relationRows: unknown[][],
  schema?: string,
  database?: string,
): Diagram {
  const scopedId = (ns: string, name: string) =>
    database ? JSON.stringify([database, ns, name]) : tableId(ns, name);
  const tables = new Map<string, Table>();
  for (const row of columnRows) {
    if (row.length !== 9) throw new Error("列元数据格式错误");
    const [
      ns,
      name,
      comment,
      field,
      type,
      nullable,
      key,
      defaultValue,
      columnComment,
    ] = row.map(value);
    if (schema && ns !== schema) continue;
    const id = scopedId(ns, name);
    const table = tables.get(id) ?? {
      id,
      ...(database ? { database } : {}),
      schema: ns,
      name,
      comment,
      columns: [],
    };
    const col: Column = {
      name: field,
      type,
      nullable: nullable === "YES",
      primaryKey: key === "PRI",
      foreignKey: false,
      unique: key === "UNI",
      comment: columnComment,
    };
    if (row[7] !== null && row[7] !== undefined)
      col.defaultValue = defaultValue;
    table.columns.push(col);
    tables.set(id, table);
  }
  const relations: Relation[] = [];
  for (const row of relationRows) {
    if (row.length !== 7) throw new Error("关系元数据格式错误");
    const [sn, source, sourceColumn, tn, target, targetColumn, label] =
      row.map(value);
    const sourceTable = scopedId(sn, source),
      targetTable = scopedId(tn, target);
    const sourceField = tables
      .get(sourceTable)
      ?.columns.find((c) => c.name === sourceColumn);
    if (sourceField) sourceField.foreignKey = true;
    if (
      tables.has(sourceTable) &&
      tables.has(targetTable) &&
      sourceColumn &&
      targetColumn
    ) {
      relations.push({
        id: JSON.stringify([
          sourceTable,
          sourceColumn,
          targetTable,
          targetColumn,
          label,
        ]),
        sourceTable,
        sourceColumn,
        targetTable,
        targetColumn,
        label,
      });
    }
  }
  return { tables: [...tables.values()], relations };
}
export async function loadDiagram(
  host: QueryHost,
  context: HostContext,
  importedDatabase?: string,
): Promise<Diagram> {
  const connectionId = context.connectionId ?? context.id;
  if (!connectionId) throw new Error("请从已连接的数据库右键菜单打开 ER X");
  if (!host.capabilities.dataApi)
    throw new Error("当前 DBX 不支持只读数据 API");
  const query = async (sql: string) => {
    const result = await host.queryData({
      connectionId,
      database: importedDatabase ?? context.database,
      schema: importedDatabase ? undefined : context.schema,
      sql,
      maxRows: 5000,
    });
    if (result.truncated)
      throw new Error(
        "系统目录超过 DBX 查询上限（5000 行或 8 MiB），无法完整显示",
      );
    return result;
  };
  const dbType = (
    context.dbType ?? (await query("SELECT 1")).dbType
  ).toLowerCase();
  if (dbType === "sqlite" && importedDatabase)
    throw new Error("SQLite 连接对应单个数据库文件");
  const catalog = catalogs[dbType];
  if (!catalog) throw new Error("暂不支持数据库类型：" + dbType);
  const columns = await query(catalog.columns);
  const relations = await query(catalog.relations);
  return normalizeCatalog(
    columns.rows,
    relations.rows,
    importedDatabase ? undefined : context.schema,
    importedDatabase,
  );
}
