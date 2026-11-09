import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  branches,
  children,
  groupStaff,
  groups,
  payments,
  relatives,
  staff,
  waitlist,
} from "@/db/schema";
import {
  type ChildInput,
  type KindergartenSnapshot,
  firstIssue,
  kindergartenRequest,
} from "@/lib/api-schemas";
import { ageLabel, initialsOf, moneyLabel } from "@/lib/format";
import { currentMonth, monthStart } from "@/lib/period";
import { ScopeError, resolveScope, scopeFailure } from "@/lib/scope";

async function branchFee(BRANCH_ID: number) {
  const db = getDb();
  const [branch] = await db
    .select({ monthlyFee: branches.monthlyFee })
    .from(branches)
    .where(eq(branches.id, BRANCH_ID));
  return branch?.monthlyFee ?? 0;
}

/**
 * Чи вибула дитина раніше цього місяця.
 *
 * Той, хто вибув цього місяця, зі списку не зникає: місяць ще триває, і його
 * склад має бути видно цілком. А от вибулі з минулих місяців до складу вже не
 * належать — саме вони накопичувались у списку роками.
 *
 * Порожня дата вибуття означає, що її просто не заповнили, а не що дитина
 * вибула вчора: такий запис теж рахуємо колишнім, інакше кожен статус без дати
 * лишався б у списку назавжди.
 */
const hasLeftEarlier = (
  status: string,
  leftAt: string | null,
  monthStarted: string,
) => status === "left" && (leftAt === null || leftAt < monthStarted);

/**
 * `hidePhones` — для власника: телефони батьків він не бачить, і сервер їх
 * йому не віддає взагалі, а не лише ховає на сторінці.
 */
async function snapshot(
  BRANCH_ID: number,
  hidePhones = false,
): Promise<KindergartenSnapshot> {
  const db = getDb();
  const fee = await branchFee(BRANCH_ID);
  const monthStarted = monthStart(currentMonth());
  const [groupRows, childRows, relativeRows, staffRows, assignments] =
    await Promise.all([
    db
      .select({
        id: groups.id,
        name: groups.name,
        ageRange: groups.ageRange,
        icon: groups.icon,
        color: groups.color,
        childCount: sql<number>`count(${children.id})::int`,
      })
      .from(groups)
      // Вибулі в складі групи не рахуються: інакше картка з роками накопичує
      // тих, хто давно не ходить, і показує число, якого в групі немає.
      // Призупинені лишаються — вони повертаються.
      .leftJoin(
        children,
        and(eq(children.groupId, groups.id), ne(children.status, "left")),
      )
      .where(eq(groups.branchId, BRANCH_ID))
      .groupBy(groups.id)
      .orderBy(asc(groups.id)),
    db
      .select({
        id: children.id,
        fullName: children.fullName,
        birthDate: children.birthDate,
        customFee: children.customFee,
        feeMode: children.feeMode,
        dailyRate: children.dailyRate,
        status: children.status,
        enrolledAt: children.enrolledAt,
        leftAt: children.leftAt,
        groupName: groups.name,
      })
      .from(children)
      .leftJoin(groups, eq(groups.id, children.groupId))
      .where(eq(children.branchId, BRANCH_ID))
      .orderBy(asc(children.id)),
    db.select().from(relatives).orderBy(asc(relatives.id)),
    // Тільки чинні працівники цієї філії: закріплювати за групою звільненого
    // немає сенсу, а в списку вибору він лише заважав би.
    db
      .select({ id: staff.id, name: staff.fullName, role: staff.role })
      .from(staff)
      .where(and(eq(staff.branchId, BRANCH_ID), eq(staff.active, true)))
      .orderBy(asc(staff.fullName)),
    db
      .select({
        groupId: groupStaff.groupId,
        id: staff.id,
        name: staff.fullName,
        role: staff.role,
      })
      .from(groupStaff)
      .innerJoin(staff, eq(staff.id, groupStaff.staffId))
      .innerJoin(groups, eq(groups.id, groupStaff.groupId))
      .where(eq(groups.branchId, BRANCH_ID))
      .orderBy(asc(staff.fullName)),
  ]);

  return {
    monthlyFee: fee,
    phonesHidden: hidePhones,
    staff: staffRows,
    groups: groupRows.map((group) => ({
      ...group,
      staff: assignments
        .filter((row) => row.groupId === group.id)
        .map(({ id, name, role }) => ({ id, name, role })),
    })),
    children: childRows.map((child) => ({
      id: child.id,
      fullName: child.fullName,
      initials: initialsOf(child.fullName),
      ageLabel: ageLabel(child.birthDate),
      birthDate: child.birthDate,
      groupName: child.groupName ?? "",
      fee: child.customFee ?? fee,
      // Поденній дитині місячна плата не нараховується, тож у списку показуємо
      // ставку за день, а не суму, якої з неї ніхто не візьме.
      feeLabel:
        child.feeMode === "daily"
          ? `${moneyLabel(child.dailyRate)}/день`
          : moneyLabel(child.customFee ?? fee),
      // «Індивідуальна» — підпис саме до місячної плати. У поденної дитини
      // місячної плати немає взагалі, тож і казати тут нічого.
      customFee: child.feeMode === "monthly" && child.customFee !== null,
      feeMode: child.feeMode,
      dailyRate: child.dailyRate,
      status: child.status,
      enrolledAt: child.enrolledAt,
      leftAt: child.leftAt,
      former: hasLeftEarlier(child.status, child.leftAt, monthStarted),
      relatives: relativeRows
        .filter((r) => r.childId === child.id)
        .map((r) => ({
          id: r.id,
          name: r.fullName,
          note: r.relation,
          phone: hidePhones ? "" : (r.phone ?? "—"),
        })),
    })),
  };
}

async function groupIdByName(BRANCH_ID: number, name: string) {
  const db = getDb();
  const [row] = await db
    .select({ id: groups.id })
    .from(groups)
    .where(sql`${groups.branchId} = ${BRANCH_ID} and ${groups.name} = ${name}`);
  return row?.id ?? null;
}

/** A fee equal to the branch rate is stored as NULL, so "individual fee" in
 *  the UI means exactly that. */
async function childValues(BRANCH_ID: number, input: ChildInput) {
  return {
    groupId: await groupIdByName(BRANCH_ID, input.groupName),
    fullName: input.fullName,
    birthDate: input.birthDate,
    // Поденній дитині місячна плата не потрібна, і форма шле сюди те, що
    // випадково лишилось у полі. Зберігаємо null — «плата філії»: інакше
    // повернення на місячну оплату дало б не суму, а забутий нуль.
    customFee:
      input.feeMode === "daily" ||
      input.fee === (await branchFee(BRANCH_ID))
        ? null
        : input.fee,
    feeMode: input.feeMode,
    // Ставка тримається лише за поденної оплати. Повернувши дитину на місячну,
    // обнуляємо: інакше стара ставка чекала б у полі й одного дня нарахувала б
    // те, про що вже ніхто не пам'ятає.
    dailyRate: input.feeMode === "daily" ? input.dailyRate : 0,
    status: input.status,
    enrolledAt: input.enrolledAt,
    leftAt: input.leftAt,
  };
}

const relativeValues = (input: ChildInput["relatives"], childId: number) =>
  input.map((r) => ({
    childId,
    fullName: r.name,
    relation: r.note || "Родич",
    phone: r.phone || null,
  }));

export async function GET(request: Request) {
  try {
    const { branchId, isOwner } = await resolveScope(
      new URL(request.url).searchParams.get("branch"),
    );
    return Response.json(await snapshot(branchId, isOwner));
  } catch (error) {
    return scopeFailure(error) ?? Response.json(
      { error: error instanceof Error ? error.message : "PostgreSQL error" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const { branchId: BRANCH_ID, canManageBranch, isOwner } = await resolveScope(
      new URL(request.url).searchParams.get("branch"),
      { write: true },
    );
    const parsed = kindergartenRequest.safeParse(await request.json());
    if (!parsed.success)
      return Response.json(
        { error: firstIssue(parsed.error) },
        { status: 400 },
      );

    const db = getDb();
    const body = parsed.data;

    if (body.kind === "group") {
      await db
        .insert(groups)
        .values({
          branchId: BRANCH_ID,
          name: body.name,
          ageRange: body.ageRange,
        })
        .onConflictDoNothing();
    } else if (body.kind === "update_group") {
      // Children reference the group by id, so a rename needs no cascade.
      const [updated] = await db
        .update(groups)
        .set({ name: body.name, ageRange: body.ageRange })
        .where(and(eq(groups.id, body.groupId), eq(groups.branchId, BRANCH_ID)))
        .returning({ id: groups.id });
      if (!updated) throw new ScopeError("Групу не знайдено", 404);
    } else if (body.kind === "group_staff") {
      // Група й усі названі працівники мають належати цій філії — інакше
      // чужого можна було б закріпити, підставивши його номер руками.
      const [group] = await db
        .select({ id: groups.id })
        .from(groups)
        .where(
          and(eq(groups.id, body.groupId), eq(groups.branchId, BRANCH_ID)),
        );
      if (!group)
        return Response.json({ error: "Групу не знайдено" }, { status: 404 });

      const allowed = body.staffIds.length
        ? await db
            .select({ id: staff.id })
            .from(staff)
            .where(
              and(
                eq(staff.branchId, BRANCH_ID),
                inArray(staff.id, body.staffIds),
              ),
            )
        : [];
      if (allowed.length !== body.staffIds.length)
        return Response.json(
          { error: "Не всі працівники належать цій філії" },
          { status: 403 },
        );

      await db.transaction(async (tx) => {
        await tx.delete(groupStaff).where(eq(groupStaff.groupId, body.groupId));
        if (allowed.length)
          await tx.insert(groupStaff).values(
            allowed.map((person) => ({
              groupId: body.groupId,
              staffId: person.id,
            })),
          );
      });
    } else if (body.kind === "child") {
      const values = await childValues(BRANCH_ID, body.child);
      await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(children)
          .values({ branchId: BRANCH_ID, ...values })
          .returning({ id: children.id });
        const kin = relativeValues(body.child.relatives, inserted.id);
        if (kin.length) await tx.insert(relatives).values(kin);
      });
    } else if (body.kind === "delete_child") {
      // Власник — у будь-якій філії, керуючий — у своїй: resolveScope до
      // чужої його не пустить, а дитину нижче шукаємо саме в цій.
      if (!canManageBranch)
        throw new ScopeError(
          "Видаляти дітей може власник або керуючий філії",
          403,
        );
      const childId = body.childId;
      await db.transaction(async (tx) => {
        // Рядок дитини блокуємо до перевірки оплат: нова оплата посилається на
        // дитину й чекатиме на це блокування, тож не проскочить між перевіркою
        // і видаленням, щоб потім зникнути каскадом.
        const [child] = await tx
          .select({ id: children.id })
          .from(children)
          .where(and(eq(children.id, childId), eq(children.branchId, BRANCH_ID)))
          .for("update");
        if (!child) throw new ScopeError("Дитину не знайдено", 404);
        // Оплати видаляються разом із дитиною, а з ними — гроші з каси й сум
        // уже закритих місяців. Таку дитину не стирають, а позначають вибулою.
        const paid = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.childId, childId));
        if (paid.length)
          throw new ScopeError(
            "У дитини є оплати, тож видалення стерло б їх із каси. Позначте дитину як «Вибула»",
            409,
          );
        // Заявка з черги, з якої дитину зарахували, лишається в черзі — лише
        // без посилання, якого більше немає.
        await tx
          .update(waitlist)
          .set({ enrolledChildId: null })
          .where(eq(waitlist.enrolledChildId, childId));
        await tx.delete(children).where(eq(children.id, childId));
      });
    } else {
      const childId = body.childId;
      const values = await childValues(BRANCH_ID, body.child);
      await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(children)
          .set(values)
          .where(and(eq(children.id, childId), eq(children.branchId, BRANCH_ID)))
          .returning({ id: children.id });
        // Родичів змінюємо лише після успішного оновлення дитини своєї філії.
        if (!updated) throw new ScopeError("Дитину не знайдено", 404);
        // Власник телефонів не бачить і шле їх порожніми: наявним родичам
        // лишаємо збережений номер, новим — той, що він сам вписав.
        const before = isOwner
          ? await tx
              .select({ id: relatives.id, phone: relatives.phone })
              .from(relatives)
              .where(eq(relatives.childId, childId))
          : [];
        await tx.delete(relatives).where(eq(relatives.childId, childId));
        const kin = relativeValues(body.child.relatives, childId).map(
          (row, index) => {
            const id = body.child.relatives[index].id;
            const kept = before.find((old) => old.id === id);
            return kept ? { ...row, phone: kept.phone } : row;
          },
        );
        if (kin.length) await tx.insert(relatives).values(kin);
      });
    }

    return Response.json(await snapshot(BRANCH_ID, isOwner));
  } catch (error) {
    return scopeFailure(error) ?? Response.json(
      { error: error instanceof Error ? error.message : "PostgreSQL error" },
      { status: 500 },
    );
  }
}
