import { getTableColumns, getTableName } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

type Row = Record<string, any>;

interface TableStore {
  rows: Row[];
  nextId: number;
}

function getColumnMap(table: PgTable) {
  const cols = getTableColumns(table) as Record<string, any>;
  const sqlToJs = new Map<string, string>();
  for (const [jsKey, col] of Object.entries(cols)) {
    sqlToJs.set(col.name, jsKey);
  }
  return { cols, sqlToJs };
}

function normalizeComparable(val: any): any {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
    const t = Date.parse(val);
    if (!Number.isNaN(t)) return t;
  }
  return val;
}

function unwrapExpr(expr: any): any {
  if (!expr || typeof expr !== 'object') return expr;
  if (Array.isArray(expr.queryChunks)) {
    const meaningful = expr.queryChunks.filter(
      (c: any) => !(c && Array.isArray(c.value) && c.value.length === 1 && (c.value[0] === '' || c.value[0] === '(' || c.value[0] === ')')),
    );
    if (meaningful.length === 1) return unwrapExpr(meaningful[0]);
  }
  return expr;
}

function evalCondition(cond: any, row: Row, sqlToJs: Map<string, string>): boolean {
  if (!cond) return true;
  const node = unwrapExpr(cond);
  const chunks: any[] | undefined = node?.queryChunks;
  if (!Array.isArray(chunks)) return true;

  // Strip surrounding parens / empty string chunks
  const parts = chunks.filter(
    (c) => !(c && Array.isArray(c.value) && c.value.length === 1 && (c.value[0] === '' || c.value[0] === '(' || c.value[0] === ')')),
  );

  // Check for compound 'and' / 'or'
  const hasAnd = parts.some((p) => Array.isArray(p?.value) && p.value[0]?.trim() === 'and');
  const hasOr = parts.some((p) => Array.isArray(p?.value) && p.value[0]?.trim() === 'or');
  if (hasAnd) {
    const subConds = parts.filter((p) => !(Array.isArray(p?.value) && p.value[0]?.trim() === 'and'));
    return subConds.every((sub) => evalCondition(sub, row, sqlToJs));
  }
  if (hasOr) {
    const subConds = parts.filter((p) => !(Array.isArray(p?.value) && p.value[0]?.trim() === 'or'));
    return subConds.some((sub) => evalCondition(sub, row, sqlToJs));
  }

  // Binary / unary column predicates: [Column, OperatorStringChunk, ParamOrArray]
  if (parts.length >= 2) {
    const colChunk = parts[0];
    const opChunk = parts[1];
    const valChunk = parts[2];

    const colName: string | undefined = colChunk?.name;
    const jsKey = colName ? (sqlToJs.get(colName) ?? colName) : undefined;
    const opStr = Array.isArray(opChunk?.value) ? String(opChunk.value[0]).trim().toLowerCase() : '';

    if (jsKey) {
      const rowVal = row[jsKey];

      if (opStr === 'is null') return rowVal === null || rowVal === undefined;
      if (opStr === 'is not null') return rowVal !== null && rowVal !== undefined;

      if (opStr === 'in' && Array.isArray(valChunk)) {
        const list = valChunk.map((item: any) => normalizeComparable(item?.value ?? item));
        return list.includes(normalizeComparable(rowVal));
      }

      const targetRaw = valChunk && typeof valChunk === 'object' && 'value' in valChunk ? valChunk.value : valChunk;
      const lhs = normalizeComparable(rowVal);
      const rhs = normalizeComparable(targetRaw);

      if (opStr === '=') return lhs === rhs;
      if (opStr === '<>' || opStr === '!=') return lhs !== rhs;
      if (opStr === '<') return lhs !== null && lhs !== undefined && lhs < rhs;
      if (opStr === '<=') return lhs !== null && lhs !== undefined && lhs <= rhs;
      if (opStr === '>') return lhs !== null && lhs !== undefined && lhs > rhs;
      if (opStr === '>=') return lhs !== null && lhs !== undefined && lhs >= rhs;
    }
  }

  // Nested single chunk
  if (parts.length === 1 && parts[0]?.queryChunks) {
    return evalCondition(parts[0], row, sqlToJs);
  }

  return true;
}

function parseOrderItem(orderArg: any, sqlToJs: Map<string, string>): { jsKey: string; dir: 'asc' | 'desc' } | null {
  if (!orderArg) return null;
  if (typeof orderArg.name === 'string') {
    return { jsKey: sqlToJs.get(orderArg.name) ?? orderArg.name, dir: 'asc' };
  }
  if (Array.isArray(orderArg.queryChunks)) {
    const chunks = orderArg.queryChunks;
    let colName: string | null = null;
    let dir: 'asc' | 'desc' = 'asc';
    for (const c of chunks) {
      if (c && typeof c.name === 'string') colName = c.name;
      if (c && Array.isArray(c.value)) {
        const text = String(c.value[0]).toLowerCase();
        if (text.includes('desc')) dir = 'desc';
      }
    }
    if (colName) {
      return { jsKey: sqlToJs.get(colName) ?? colName, dir };
    }
  }
  return null;
}

function applyDefaults(table: PgTable, input: Row, store: TableStore): Row {
  const { cols } = getColumnMap(table);
  const row: Row = { ...input };
  const now = new Date();

  for (const [jsKey, col] of Object.entries(cols)) {
    if (col.primary && col.columnType === 'PgSerial' && (row[jsKey] === undefined || row[jsKey] === null)) {
      row[jsKey] = store.nextId++;
      continue;
    }
    if (row[jsKey] === undefined) {
      if (col.hasDefault) {
        if (col.default !== undefined) {
          if (typeof col.default === 'object' && col.default !== null && Array.isArray(col.default.queryChunks)) {
            row[jsKey] = new Date(now.getTime());
          } else if (typeof col.default === 'object' && col.default !== null) {
            row[jsKey] = structuredClone(col.default);
          } else {
            row[jsKey] = col.default;
          }
        } else if (col.dataType === 'date') {
          row[jsKey] = new Date(now.getTime());
        } else {
          row[jsKey] = null;
        }
      } else {
        row[jsKey] = null;
      }
    }
  }
  return row;
}

export function createInMemoryDb() {
  const stores = new Map<string, TableStore>();

  const getStore = (table: PgTable): TableStore => {
    const name = getTableName(table);
    let store = stores.get(name);
    if (!store) {
      store = { rows: [], nextId: 1 };
      stores.set(name, store);
    }
    return store;
  };

  const api: {
    select: (projection?: Record<string, any>) => any;
    insert: (table: PgTable) => any;
    update: (table: PgTable) => any;
    delete: (table: PgTable) => any;
    transaction: <T>(fn: (tx: any) => Promise<T>) => Promise<T>;
  } = {
    select(projection?: Record<string, any>) {
      let targetTable: PgTable | null = null;
      let whereCond: any = null;
      let orderSpecs: any[] = [];
      let limitVal: number | null = null;

      const execute = async () => {
        if (!targetTable) return [];
        const store = getStore(targetTable);
        const { sqlToJs } = getColumnMap(targetTable);

        let result = whereCond
          ? store.rows.filter((r) => evalCondition(whereCond, r, sqlToJs))
          : [...store.rows];

        if (orderSpecs.length > 0) {
          const parsedOrders = orderSpecs
            .map((o) => parseOrderItem(o, sqlToJs))
            .filter((x): x is NonNullable<typeof x> => x !== null);
          result = [...result].sort((a, b) => {
            for (const { jsKey, dir } of parsedOrders) {
              const va = normalizeComparable(a[jsKey]);
              const vb = normalizeComparable(b[jsKey]);
              if (va === vb) continue;
              if (va === null || va === undefined) return dir === 'asc' ? -1 : 1;
              if (vb === null || vb === undefined) return dir === 'asc' ? 1 : -1;
              if (va < vb) return dir === 'asc' ? -1 : 1;
              if (va > vb) return dir === 'asc' ? 1 : -1;
            }
            return 0;
          });
        }

        if (limitVal !== null && limitVal >= 0) {
          result = result.slice(0, limitVal);
        }

        if (projection && Object.keys(projection).length > 0) {
          return result.map((r) => {
            const out: Row = {};
            for (const [alias, col] of Object.entries(projection)) {
              const colName: string | undefined = col?.name;
              const jsKey = colName ? (sqlToJs.get(colName) ?? colName) : alias;
              out[alias] = r[jsKey];
            }
            return out;
          });
        }

        return result.map((r) => ({ ...r }));
      };

      const builder: any = {
        from(table: PgTable) {
          targetTable = table;
          return builder;
        },
        where(cond: any) {
          whereCond = cond;
          return builder;
        },
        orderBy(...orders: any[]) {
          orderSpecs = orders;
          return builder;
        },
        limit(n: number) {
          limitVal = n;
          return builder;
        },
        then(onFulfilled: any, onRejected: any) {
          return execute().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },

    insert(table: PgTable) {
      const store = getStore(table);
      const { sqlToJs } = getColumnMap(table);
      let inputRows: Row[] = [];
      let conflictCfg: { target: any; set: Row } | null = null;

      const execute = async () => {
        const inserted: Row[] = [];
        for (const raw of inputRows) {
          if (conflictCfg) {
            const targetCols = Array.isArray(conflictCfg.target)
              ? conflictCfg.target
              : [conflictCfg.target];
            const matchIdx = store.rows.findIndex((existing) =>
              targetCols.every((col: any) => {
                const jsKey = col?.name ? (sqlToJs.get(col.name) ?? col.name) : undefined;
                return jsKey && existing[jsKey] === raw[jsKey];
              }),
            );
            if (matchIdx >= 0) {
              const updated = { ...store.rows[matchIdx] };
              for (const [k, v] of Object.entries(conflictCfg.set)) {
                if (v !== undefined) updated[k] = v;
              }
              store.rows[matchIdx] = updated;
              inserted.push({ ...updated });
              continue;
            }
          }
          const fullRow = applyDefaults(table, raw, store);
          store.rows.push(fullRow);
          inserted.push({ ...fullRow });
        }
        return inserted;
      };

      const builder: any = {
        values(val: Row | Row[]) {
          inputRows = Array.isArray(val) ? val : [val];
          return builder;
        },
        onConflictDoUpdate(cfg: { target: any; set: Row }) {
          conflictCfg = cfg;
          return builder;
        },
        returning() {
          return execute();
        },
        then(onFulfilled: any, onRejected: any) {
          return execute().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },

    update(table: PgTable) {
      const store = getStore(table);
      const { sqlToJs } = getColumnMap(table);
      let patch: Row = {};
      let whereCond: any = null;

      const execute = async () => {
        const updatedRows: Row[] = [];
        for (let i = 0; i < store.rows.length; i++) {
          const row = store.rows[i];
          if (!whereCond || evalCondition(whereCond, row, sqlToJs)) {
            const next = { ...row };
            for (const [k, v] of Object.entries(patch)) {
              if (v !== undefined) next[k] = v;
            }
            store.rows[i] = next;
            updatedRows.push({ ...next });
          }
        }
        return updatedRows;
      };

      const builder: any = {
        set(val: Row) {
          patch = val;
          return builder;
        },
        where(cond: any) {
          whereCond = cond;
          return builder;
        },
        returning() {
          return execute();
        },
        then(onFulfilled: any, onRejected: any) {
          return execute().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },

    delete(table: PgTable) {
      const store = getStore(table);
      const { sqlToJs } = getColumnMap(table);
      let whereCond: any = null;

      const execute = async () => {
        const kept: Row[] = [];
        const deleted: Row[] = [];
        for (const row of store.rows) {
          if (!whereCond || evalCondition(whereCond, row, sqlToJs)) {
            deleted.push({ ...row });
          } else {
            kept.push(row);
          }
        }
        store.rows = kept;

        // Basic cascade cleanup for dataset -> datasetUploads
        if (getTableName(table) === 'datasets' && deleted.length > 0) {
          const uploadsStore = stores.get('dataset_uploads');
          if (uploadsStore) {
            const deletedIds = new Set(deleted.map((d) => d.id));
            uploadsStore.rows = uploadsStore.rows.filter((u) => !deletedIds.has(u.datasetId));
          }
        }

        return deleted;
      };

      const builder: any = {
        where(cond: any) {
          whereCond = cond;
          return builder;
        },
        returning() {
          return execute();
        },
        then(onFulfilled: any, onRejected: any) {
          return execute().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },

    async transaction<T>(fn: (tx: typeof api) => Promise<T>): Promise<T> {
      return fn(api);
    },
  };

  return api;
}
