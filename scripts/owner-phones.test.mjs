import assert from "node:assert/strict";
import test from "node:test";
import { load, schemas, tables, orm, fixture, database, ScopeError } from "./test-helpers.mjs";

// Власник телефонів батьків не бачить: ні в «Дітях та групах», ні в «Черзі».
// Сервер їх йому не віддає, а його правки збережених номерів не стирають.

const scope = (isOwner) => ({
  ScopeError, resolveScope: async () => ({ branchId: 1, canManageBranch: true, isOwner }),
  scopeFailure: (error) => error instanceof ScopeError ? Response.json({ error: error.message }, { status: error.status }) : null,
});
const request = (route, body) => new Request(`http://localhost/api/${route}?branch=1`, body && {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

function setup(isOwner) {
  const data = fixture();
  Object.assign(data.relatives[0], { relation: "Мама", phone: "+380501112233" });
  data.waitlist.push({
    id: 1, branchId: 1, enrolledChildId: null, childName: "Waiting", childBirthDate: null,
    parentName: "Parent", parentPhone: "+380671234567", parentEmail: "", preferredGroupId: null,
    desiredFrom: null, status: "waiting", note: null, createdAt: new Date("2026-09-01"),
  });
  const db = database(data);
  const common = {
    "drizzle-orm": orm, "@/db": { getDb: () => db }, "@/db/schema": tables,
    "@/lib/api-schemas": schemas, "@/lib/scope": scope(isOwner),
  };
  const kids = load("app/api/kindergarten/route.ts", {
    ...common,
    "@/lib/format": { ageLabel: () => "", initialsOf: () => "", moneyLabel: String },
    "@/lib/period": { currentMonth: () => "2026-10", monthStart: (month) => `${month}-01` },
  });
  const enrollment = load("lib/waitlist-enrollment.ts", { ...common, "./scope": { ScopeError } });
  const queue = load("app/api/waitlist/route.ts", {
    ...common, "@/lib/format": { ageLabel: () => "" }, "@/lib/waitlist-enrollment": enrollment,
  });
  return { data, kids, queue };
}

const childEdit = (relatives) => ({
  kind: "update_child", childId: 1,
  child: { fullName: "Child 1", groupName: "Group 1", fee: 1000, status: "active", relatives },
});

test("Власник не отримує телефонів батьків, керуючий — отримує", async () => {
  for (const [isOwner, phone, queuePhone] of [[true, "", ""], [false, "+380501112233", "+380671234567"]]) {
    const { kids, queue } = setup(isOwner);
    const children = await (await kids.GET(request("kindergarten"))).json();
    assert.equal(children.phonesHidden, isOwner);
    assert.equal(children.children.find((c) => c.id === 1).relatives[0].phone, phone);
    const waitlist = await (await queue.GET(request("waitlist"))).json();
    assert.equal(waitlist.phonesHidden, isOwner);
    assert.equal(waitlist.rows[0].parentPhone, queuePhone);
  }
});

test("Правка дитини власником не стирає збережений номер, а новому родичу його можна вписати", async () => {
  const { data, kids } = setup(true);
  const response = await kids.POST(request("kindergarten", childEdit([
    { id: 1, name: "Parent 1", note: "Мама", phone: "" },
    { name: "Тато", note: "Тато", phone: "+380990000000" },
  ])));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const phones = data.relatives.filter((r) => r.childId === 1).map((r) => r.phone);
  assert.deepEqual(phones, ["+380501112233", "+380990000000"]);
  // У відповіді номерів так само немає.
  const body = await response.json();
  assert.ok(body.children.find((c) => c.id === 1).relatives.every((r) => r.phone === ""));
});

test("Керуючий, як і раніше, змінює телефон родича", async () => {
  const { data, kids } = setup(false);
  await kids.POST(request("kindergarten", childEdit([{ id: 1, name: "Parent 1", note: "Мама", phone: "+380500000000" }])));
  assert.equal(data.relatives.find((r) => r.childId === 1).phone, "+380500000000");
});

const entry = (parentPhone) => ({
  kind: "update", entryId: 1, childName: "Waiting", parentName: "Parent", parentPhone,
});

test("Правка заявки власником лишає збережений телефон", async () => {
  const { data, queue } = setup(true);
  const response = await queue.POST(request("waitlist", entry("")));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(data.waitlist[0].parentPhone, "+380671234567");
  assert.equal((await response.json()).rows[0].parentPhone, "");
});

test("Без телефону заявку не можна додати, а керуючому — й зберегти", async () => {
  const owner = setup(true);
  const add = await owner.queue.POST(request("waitlist", { ...entry(""), kind: "add" }));
  assert.equal(add.status, 400);
  const manager = setup(false);
  const update = await manager.queue.POST(request("waitlist", entry("")));
  assert.equal(update.status, 400);
  assert.equal(manager.data.waitlist[0].parentPhone, "+380671234567");
});

test("Перенесення заявки в групу власником бере збережений телефон", async () => {
  const { data, queue } = setup(true);
  const response = await queue.POST(request("waitlist", {
    kind: "enroll", entryId: 1, groupId: 1, enrolledAt: "2026-11-01",
    entry: { childName: "Waiting", parentName: "Parent", parentPhone: "" },
  }));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const child = data.children.find((c) => c.fullName === "Waiting");
  assert.equal(data.relatives.find((r) => r.childId === child.id).phone, "+380671234567");
  assert.equal(data.waitlist[0].parentPhone, "+380671234567");
});
