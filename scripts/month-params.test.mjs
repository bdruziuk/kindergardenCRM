import assert from "node:assert/strict";
import test from "node:test";
import { load, schemas, tables, orm, fixture, database, ScopeError } from "./test-helpers.mjs";

// Заморожені параметри місяця: закриття фіксує ставки, плати й склад, і з
// ними місяць рахується далі — закритий чи відкритий наново. Виплати й табель
// при цьому живі.
//
// Вересень 2026 — 22 робочі дні. Працівник 1 на окладі 22 000 з одним
// відпрацьованим днем (1 вересня) заробляє рівно 1 000. Дитина 1 — на платі
// філії, 1 000.

function setup() {
  const data = fixture();
  Object.assign(data.staff[0], {
    salaryType: "monthly", monthlyRate: 22000, dailyRate: 0, lessonRate: 0,
    vacationQuota: 0, dayOffQuota: 0, active: true,
  });
  for (const child of data.children) Object.assign(child, { status: "active", customFee: null });

  const db = { getDb: () => database(data) };
  const period = load("lib/period.ts", { "./api-schemas": schemas });
  const base = { "drizzle-orm": orm, "@/db": db, "@/db/schema": tables, "./period": period };
  const queries = load("lib/queries.ts", { ...base, "./format": { initialsOf: () => "C" } });
  const closes = load("lib/month-close.ts", { ...base, "./scope": { ScopeError } });
  const params = load("lib/month-params.ts", base);

  // Закриття зберігає ті самі сторінки, що бачить людина.
  const close = async (month = "2026-09") => {
    const { info, rows } = await queries.staffWithAttendance(1, month);
    const children = await queries.childrenWithPayments(1, month);
    await closes.closeMonth(1, month, 1, {
      payments: { rows: children }, staff: { ...info, rows }, finances: {},
    });
  };
  const person = async (id = 1) =>
    (await queries.staffWithAttendance(1, "2026-09")).rows.find((row) => row.id === id);
  const child = async (id = 1) =>
    (await queries.childrenWithPayments(1, "2026-09")).find((row) => row.id === id);
  return { data, queries, closes, params, close, person, child };
}

/** Те, що змінюється в довідниках уже після закриття. */
function raiseRates(data) {
  data.staff[0].monthlyRate = 44000;
  data.branches[0].monthlyFee = 2000;
}

test("A raise after closing does not change the closed month", async () => {
  const { data, close, person, child } = setup();
  await close();
  raiseRates(data);
  assert.equal((await person()).salary, 1000);
  assert.equal((await person()).monthlyRate, 22000);
  assert.equal((await child()).fee, 1000);
});

test("Salary paid for a closed month after closing shows in that month", async () => {
  const { data, close, person } = setup();
  await close();
  data.salaryPayments.push({
    id: 1, staffId: 1, month: "2026-09-01", kind: "salary", amount: 1000,
    method: "cash", paidAt: "2026-10-03",
  });
  const row = await person();
  assert.equal(row.paidOut.total, 1000);
  assert.equal(row.remaining, 0);
});

test("Reopening keeps the frozen rates, and closing again keeps them too", async () => {
  const { data, closes, close, person, child } = setup();
  await close();
  raiseRates(data);
  await closes.openMonth(1, "2026-09");
  assert.equal(data.monthCloses.length, 0, "the month is open");
  assert.equal(data.monthParams.length, 1, "its rates are not");
  assert.equal((await person()).salary, 1000);
  assert.equal((await child()).fee, 1000);

  await close();
  assert.equal(data.monthParams.length, 1);
  assert.equal((await person()).salary, 1000);
});

test("A worked day added after reopening is paid at the frozen rate", async () => {
  const { data, closes, close, person } = setup();
  data.staffAttendance[0].kind = "absent";
  await close();
  assert.equal((await person()).salary, 0);
  raiseRates(data);
  await closes.openMonth(1, "2026-09");
  data.staffAttendance[0].kind = "worked";
  assert.equal((await person()).salary, 1000, "22 000 / 22 days, not 44 000 / 22");
});

test("People who joined after closing do not appear in the closed month", async () => {
  const { data, close, queries } = setup();
  await close();
  data.staff.push({
    id: 9, branchId: 1, fullName: "New hire", active: true, salaryType: "monthly",
    monthlyRate: 30000, dailyRate: 0, lessonRate: 0, vacationQuota: 0, dayOffQuota: 0,
  });
  data.children.push({
    id: 9, branchId: 1, groupId: 1, fullName: "New child", status: "active",
    customFee: null, feeMode: "monthly", dailyRate: 0,
  });
  const staffIds = (await queries.staffWithAttendance(1, "2026-09")).rows.map((row) => row.id);
  const childIds = (await queries.childrenWithPayments(1, "2026-09")).map((row) => row.id);
  assert.deepEqual(staffIds, [1]);
  assert.deepEqual(childIds, [1]);
});

test("Someone new still shows in a past month where they have records", async () => {
  const { data, close, child } = setup();
  await close();
  data.children.push({
    id: 9, branchId: 1, groupId: 1, fullName: "New child", status: "active",
    customFee: 1500, feeMode: "monthly", dailyRate: 0,
  });
  data.payments.push({
    id: 1, childId: 9, billingMonth: "2026-09-01", amount: 1500, method: "cash",
    paidAt: "2026-09-20", purpose: "tuition",
  });
  assert.equal((await child(9)).fee, 1500);
});

test("A child who left after closing is still billed for the closed month", async () => {
  const { data, close, child } = setup();
  await close();
  data.children[0].status = "left";
  const row = await child();
  assert.equal(row.fee, 1000);
  assert.equal(row.left, false);
});

test("A month closed before parameters existed takes them from its snapshot", async () => {
  const { data, closes, person, child } = setup();
  // Знімок старого формату: без `active`, `feeMode`, `left` — і з 11
  // робочими днями, наче тоді врахували свята.
  data.monthCloses.push({
    id: 1, branchId: 1, month: "2026-09-01", closedAt: new Date(),
    data: JSON.stringify({
      staff: { workdays: 11, rows: [{ id: 1, salaryType: "monthly", monthlyRate: 22000, dailyRate: 0, lessonRate: 0 }] },
      payments: { rows: [{ id: 1, fee: 1000 }] },
    }),
  });
  raiseRates(data);
  assert.equal((await person()).salary, 2000, "22 000 / 11 frozen workdays");
  assert.equal((await child()).fee, 1000);

  await closes.openMonth(1, "2026-09");
  assert.equal(data.monthParams.length, 1, "reopening keeps what the snapshot held");
  assert.equal((await person()).salary, 2000);
});

test("A month never closed is computed from today's rates", async () => {
  const { data, person, child } = setup();
  raiseRates(data);
  assert.equal((await person()).salary, 2000);
  assert.equal((await child()).fee, 2000);
});

test("Old snapshots fill in what they lack the way it was counted then", () => {
  const { params } = setup();
  const result = params.paramsFromSnapshot({
    staff: { rows: [{ id: 3, salaryType: "lesson", lessonRate: 400 }] },
    payments: { rows: [{ id: 5, fee: 13000 }] },
  });
  assert.deepEqual(result.staff[3], {
    salaryType: "lesson", monthlyRate: 0, dailyRate: 0, lessonRate: 400,
    vacationQuota: 0, dayOffQuota: 0, active: true,
  });
  assert.deepEqual(result.children[5], { feeMode: "monthly", fee: 13000, dailyRate: 0, left: false });
  assert.equal(result.workdays, 0, "unknown workdays fall back to the calendar");
});
