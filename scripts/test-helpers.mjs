import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

// Run real route handlers and Zod schemas against a small in-memory query
// adapter. No credentials, server, or application database are used.
const require = createRequire(import.meta.url);
const root = new URL("../", import.meta.url);
export function load(relative, mocks = {}) {
  const source = ts.transpileModule(readFileSync(new URL(relative, root), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", source)(
    (name) => Object.hasOwn(mocks, name) ? mocks[name]
      : name === "./month-params" ? monthParamsFor(mocks)
      : require(name),
    loaded, loaded.exports,
  );
  return loaded.exports;
}
// Заморожені параметри місяця читаються з тієї самої бази, що й решта модуля,
// тож підставляється справжній модуль поверх його ж підмін — без заглушки, яка
// мовчки вдавала б, що параметрів немає.
function monthParamsFor(mocks) {
  return load("lib/month-params.ts", {
    "drizzle-orm": mocks["drizzle-orm"] ?? {},
    "@/db": mocks["@/db"] ?? {},
    "@/db/schema": mocks["@/db/schema"] ?? {},
    "./period": mocks["./period"] ?? { monthStart: (month) => `${month.slice(0, 7)}-01` },
  });
}
export const schemas = load("lib/api-schemas.ts");
// Гроші й правила боргу — справжні модулі: підміняти їх заглушками означало б
// перевіряти заглушки. Підміняється лише те, що ходить у базу.
export const money = load("lib/money.ts");
export const cash = load("lib/cash.ts", { "./money": money, "./api-schemas": schemas });
/** Запити до каси, які тест може перекрити по одному. */
export const cashQueries = (overrides = {}) => ({
  monthRange: (month) => {
    const [year, number] = month.split("-").map(Number);
    const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
    return { from: `${month}-01`, until: `${next}-01` };
  },
  yearRange: (year) => ({ from: `${year}-01-01`, until: `${year + 1}-01-01` }),
  cashIncome: async () => [],
  cashExpense: async () => ({ salary: [], other: [] }),
  openingBalances: async () => ({}),
  openingAt: async () => ({ opening: {}, since: null }),
  payrollDebt: async () => [],
  salaryPayoutsPaid: async () => [],
  ...overrides,
});
/** Стандартний набір підмін для модулів, що читають гроші. */
export const cashMocks = (overrides = {}) => ({
  "@/lib/money": money,
  "@/lib/cash": cash,
  "@/lib/cash-queries": cashQueries(overrides),
});
const columns = {
  payments: ["purpose", "id", "childId", "billingMonth", "amount", "method", "paidAt"],
  paymentReceipts: ["id", "paymentId", "fileName", "mime", "data", "size"],
  salaryPayments: ["id", "staffId", "month", "amount", "kind", "method", "paidAt", "note"],
  transactions: ["direction", "id", "branchId", "occurredAt", "amount", "category", "method", "note"],
  cashOpeningBalances: ["id", "branchId", "method", "amount", "asOf", "note", "createdBy"],
  monthCloses: ["id", "branchId", "month", "data", "closedAt"],
  monthParams: ["id", "branchId", "month", "data", "updatedAt"],
  branches: ["id", "kindergartenId", "monthlyFee"],
  children: ["id", "branchId", "groupId", "fullName", "customFee", "feeMode", "dailyRate", "status", "birthDate", "enrolledAt", "leftAt"],
  childMonthDays: ["id", "childId", "month", "days"],
  groups: ["id", "branchId", "name", "ageRange", "icon", "color"],
  relatives: ["id", "childId", "fullName", "relation", "phone", "email"],
  staff: ["id", "branchId", "fullName", "role", "active", "phone", "birthDate", "salaryType", "monthlyRate", "dailyRate", "lessonRate", "vacationQuota", "dayOffQuota"],
  staffDeductions: ["id", "staffId", "month", "amount", "note"],
  lessons: ["id", "staffId", "workDate", "note"],
  staffAttendance: ["id", "staffId", "workDate", "kind"],
  groupStaff: ["groupId", "staffId"],
  waitlist: ["id", "branchId", "enrolledChildId", "childName", "childBirthDate", "parentName", "parentPhone", "parentEmail", "preferredGroupId", "desiredFrom", "status", "note", "createdAt"],
  ageCategories: ["id", "branchId", "name", "fromYear", "toYear"],
};
export const tables = Object.fromEntries(Object.entries(columns).map(([name, keys]) => [name, {
  tableName: name,
  ...Object.fromEntries(keys.map((key) => [key, { table: name, key }])),
}]));
const value = (column, row) => column?.table ? row[column.table]?.[column.key] : column;
export const orm = {
  eq: (a, b) => (row) => value(a, row) === value(b, row),
  ne: (a, b) => (row) => value(a, row) !== value(b, row),
  and: (...conditions) => (row) => conditions.every((condition) => condition(row)),
  inArray: (column, values) => (row) => values.includes(value(column, row)),
  asc: () => null,
  desc: () => null,
  sql: (strings, ...args) => strings.join("").includes(" and ")
    ? (row) => value(args[0], row) === args[1] && value(args[2], row) === args[3]
    : 0,
};
export function fixture() {
  const data = Object.fromEntries(Object.keys(tables).map((name) => [name, []]));
  for (const branchId of [1, 2, 3]) {
    data.branches.push({ id: branchId, kindergartenId: branchId === 3 ? 2 : 1, monthlyFee: 1000 });
    data.groups.push({ id: branchId, branchId, name: `Group ${branchId}` });
    data.children.push({ id: branchId, branchId, groupId: branchId, fullName: `Child ${branchId}`, feeMode: "monthly", dailyRate: 0 });
    data.relatives.push({ id: branchId, childId: branchId, fullName: `Parent ${branchId}` });
    data.staff.push({ id: branchId, branchId, fullName: `Staff ${branchId}`, active: true });
    data.lessons.push({ id: branchId, staffId: branchId, workDate: "2026-09-01", note: "Original" });
    data.staffAttendance.push({ id: branchId, staffId: branchId, workDate: "2026-09-01", kind: "worked" });
  }
  return data;
}
export function database(data) {
  function query(kind, table, selection) {
    let condition = () => true, fields, conflict, joins = [];
    const chain = {
      from: (next) => { table = next; return chain; },
      where: (next) => { condition = next; return chain; },
      set: (next) => { fields = next; return chain; },
      values: (next) => { fields = next; return chain; },
      returning: (next) => { selection = next; return chain; },
      orderBy: () => chain,
      // Рядкове блокування ні на що не впливає, поки все в пам'яті й на одному
      // потоці, — але виклик має пройти, бо так пишуться справжні запити.
      for: () => chain,
      groupBy: () => chain,
      onConflictDoUpdate: (next) => { conflict = next; return chain; },
      onConflictDoNothing: () => chain,
      innerJoin: (next, on) => { joins.push({ next, on, left: false }); return chain; },
      leftJoin: (next, on) => { joins.push({ next, on, left: true }); return chain; },
      then(resolve, reject) {
        try {
          let rows = data[table.tableName].map((row) => ({ [table.tableName]: row }));
          for (const { next, on, left } of joins) {
            rows = rows.flatMap((row) => {
              const matches = data[next.tableName].map((other) => ({ ...row, [next.tableName]: other })).filter(on);
              return matches.length ? matches : left ? [row] : [];
            });
          }
          rows = rows.filter(condition);
          if (kind === "update") rows.forEach((row) => Object.assign(row[table.tableName], fields));
          if (kind === "delete") data[table.tableName] = data[table.tableName].filter((row) => !rows.some((item) => item[table.tableName] === row));
          if (kind === "insert") {
            rows = (Array.isArray(fields) ? fields : [fields]).map((item) => {
              const existing = conflict && data[table.tableName].find((row) => (Array.isArray(conflict.target) ? conflict.target : [conflict.target]).every((column) => row[column.key] === item[column.key]));
              const row = existing || { id: 100, ...item };
              if (existing) Object.assign(existing, conflict.set);
              else data[table.tableName].push(row);
              return { [table.tableName]: row };
            });
          }
          return Promise.resolve(rows.map((row) => selection
            ? Object.fromEntries(Object.entries(selection).map(([key, column]) => [key, value(column, row)]))
            : row[table.tableName])).then(resolve, reject);
        } catch (error) { return Promise.reject(error).then(resolve, reject); }
      },
    };
    return chain;
  }
  const db = {
    select: (selection) => query("select", null, selection),
    update: (table) => query("update", table),
    delete: (table) => query("delete", table),
    insert: (table) => query("insert", table),
    // Порадчі блокування в пам'яті теж ні на що не впливають, але виклик має
    // пройти: так пишуться справжні запити.
    execute: async () => [],
    transaction: async (callback) => {
      const before = structuredClone(data);
      try { return await callback(db); }
      catch (error) { Object.assign(data, before); throw error; }
    },
  };
  return db;
}
export class ScopeError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
