// 備份檔的組成工具（純函式，不依賴畫面，也方便測試）
//
// 還原方式（命令列）：
//   1. 新資料庫先用 schema.sql 建立空的資料表
//   2. npx wrangler d1 execute quotation-db --remote --file=備份檔.sql

// 資料表的寫入順序（父表在前）。名單以外的資料表（日後新增的）會接在後面
export const TABLE_ORDER = [
  'users', 'customers', 'items', 'bundles', 'bundle_items',
  'projects', 'quotes', 'quote_items', 'payments', 'payment_requests',
  'counters', 'settings', 'templates',
];

export function sortTables(names) {
  const known = TABLE_ORDER.filter((n) => names.includes(n));
  const rest = names.filter((n) => !TABLE_ORDER.includes(n)).sort();
  return [...known, ...rest];
}

export function sqlValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  return "'" + String(v).replace(/'/g, "''") + "'";
}

// 這兩張表在 schema.sql 建好時就有預設資料（計數器的起始列），還原時要用覆蓋，不然會主鍵衝突
const REPLACE_TABLES = new Set(['counters', 'settings']);

export function buildSql(names, data, exportedAt) {
  const lines = [
    '-- 報價系統資料備份（只有資料，不含資料表定義）',
    `-- 匯出時間：${exportedAt}`,
    '-- 還原：先用 schema.sql 建立空的資料表，再執行本檔案',
    'PRAGMA defer_foreign_keys=TRUE;',
  ];
  // 案件記著「採用哪一版報價」，報價又記著「屬於哪個案件」，兩者互相參照。
  // 為了不依賴資料庫的外鍵延遲設定，案件先以「尚未採用」寫入，全部資料寫完後再補上採用版本。
  const afterAll = [];
  for (const name of sortTables(names)) {
    const t = data[name];
    if (!t || !t.rows.length) continue;
    const cols = t.columns.map((c) => `"${c}"`).join(',');
    const verb = REPLACE_TABLES.has(name) ? 'INSERT OR REPLACE' : 'INSERT';
    const adoptIdx = name === 'projects' ? t.columns.indexOf('adopted_quote_id') : -1;
    const idIdx = t.columns.indexOf('id');
    for (const row of t.rows) {
      let values = row;
      if (adoptIdx >= 0 && idIdx >= 0 && row[adoptIdx] !== null && row[adoptIdx] !== undefined) {
        afterAll.push(`UPDATE "projects" SET "adopted_quote_id" = ${sqlValue(row[adoptIdx])} WHERE "id" = ${sqlValue(row[idIdx])};`);
        values = row.map((v, i) => (i === adoptIdx ? null : v));
      }
      lines.push(`${verb} INTO "${name}" (${cols}) VALUES (${values.map(sqlValue).join(',')});`);
    }
  }
  lines.push(...afterAll);
  return lines.join('\n') + '\n';
}

export function buildJson(schema, data, exportedAt) {
  return JSON.stringify({ exported_at: exportedAt, schema, tables: data });
}

// 台灣時間的檔名時間：20261107-1530
export function twStamp(date = new Date()) {
  const iso = new Date(date.getTime() + 8 * 3600 * 1000).toISOString(); // 2026-11-07T15:30:00.000Z
  return iso.slice(0, 10).replace(/-/g, '') + '-' + iso.slice(11, 13) + iso.slice(14, 16);
}
