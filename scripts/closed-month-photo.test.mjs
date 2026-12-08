import assert from "node:assert/strict";
import test from "node:test";
import { load, schemas, tables, orm, fixture, database, ScopeError } from "./test-helpers.mjs";

// Закритий місяць рахується так само, як відкритий: ставки в ньому заморожені
// (`lib/month-params.ts`), а фото й виплати — живі. Тож маршрут не віддає
// знімок, а лише позначає місяць закритим.

function setup() {
  const data = fixture();
  const calls = [];
  const live = {
    rows: [{ id: 1, name: "Staff 1", salary: 1234, hasPhoto: true, paidOut: { total: 1234 } }],
    summary: { salaryTotal: 1234 },
  };
  const { GET } = load("app/api/staff/route.ts", {
    "drizzle-orm": orm,
    "@/db": { getDb: () => database(data) },
    "@/db/schema": tables,
    "@/lib/api-schemas": schemas,
    "@/lib/period": { currentMonth: () => "2026-10", monthStart: (month) => `${month}-01` },
    "@/lib/month-close": {
      assertMonthOpen: async () => {},
      loadClose: async () => ({
        closedAt: "2026-10-01T10:00:00.000Z",
        // Знімок лишається архівом і на відповідь не впливає.
        snapshot: { staff: { rows: [{ id: 1, salary: 999, hasPhoto: false, paidOut: { total: 0 } }] } },
      }),
    },
    "@/lib/payouts": {},
    "@/lib/snapshots": { staffSnapshot: async (...args) => { calls.push(args); return live; } },
    "@/lib/scope": {
      ScopeError, resolveScope: async () => ({ branchId: 1 }),
      scopeFailure: (error) => error instanceof ScopeError ? Response.json({ error: error.message }, { status: error.status }) : null,
    },
  });
  return { GET, calls };
}

test("A closed month is calculated with frozen rates, today's photos and later payouts", async () => {
  const { GET, calls } = setup();
  const body = await (await GET(new Request("http://localhost/api/staff?month=2026-09"))).json();
  assert.deepEqual(calls, [[1, "2026-09"]]);
  assert.equal(body.closed, true);
  assert.equal(body.closedAt, "2026-10-01T10:00:00.000Z");
  assert.equal(body.rows[0].hasPhoto, true, "photo added after closing is shown");
  assert.equal(body.rows[0].paidOut.total, 1234, "salary paid after closing is shown");
  assert.equal(body.summary.salaryTotal, 1234);
});
