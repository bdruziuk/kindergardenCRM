import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { monthCloses } from "@/db/schema";
import { loadMonthParams, paramsFromSnapshot, saveMonthParams } from "./month-params";
import { monthStart } from "./period";
import { ScopeError } from "./scope";

/**
 * Закриття місяця.
 *
 * Сторінки місяця рахуються з довідників, які змінюються далі: плата за садок,
 * ставки, склад дітей і персоналу. Перерахунок минулого сьогоднішніми
 * значеннями показував би неправду, тож закритий місяць віддається зі знімка й
 * більше не редагується.
 *
 * Знімок — обчислені сторінки, а не сировина: мета саме в тому, щоб показати
 * рівно те, що бачили на момент закриття.
 */
export type MonthSnapshot = {
  payments: unknown;
  staff: unknown;
  finances: unknown;
  /** Може бути відсутнім у знімках, знятих до появи «Огляду» в закритті. */
  dashboard?: unknown;
};

/** Досить того, що вміє виконати запит: і пул, і транзакція підходять. */
type Executor = { execute: (query: ReturnType<typeof sql>) => Promise<unknown> };

/**
 * Закриття місяця й запис руху грошей у той самий місяць змагаються за один
 * стан: перевірка «місяць ще відкритий» і сам запис — це два кроки, і між ними
 * місяць може закритися. Порадче блокування на пару «філія + місяць» ставить
 * обидві дії в чергу, тож операція або встигає до закриття, або дістає
 * відмову — але не потрапляє в уже знятий знімок.
 *
 * Блокування тримається до кінця транзакції й знімається само.
 */
export async function lockFinancialMonth(
  db: Executor,
  branchId: number,
  month: string,
) {
  const key = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  await db.execute(
    sql`select pg_advisory_xact_lock(${branchId}::int, ${key}::int)`,
  );
}

export type CloseState = {
  closed: boolean;
  closedAt: string | null;
};

/** Знімок закритого місяця, або null, якщо місяць відкритий. */
export async function loadClose(branchId: number, month: string) {
  const [row] = await getDb()
    .select({
      data: monthCloses.data,
      closedAt: monthCloses.closedAt,
    })
    .from(monthCloses)
    .where(
      and(
        eq(monthCloses.branchId, branchId),
        eq(monthCloses.month, monthStart(month)),
      ),
    );
  if (!row) return null;

  return {
    closedAt: row.closedAt.toISOString(),
    snapshot: JSON.parse(row.data) as MonthSnapshot,
  };
}

/**
 * Кожна зміна, що потрапляє в закритий місяць, відхиляється тут.
 *
 * Перевірка стоїть у маршрутах, а не в інтерфейсі: сховати кнопку недостатньо,
 * бо запит можна надіслати й повз неї, а мовчки прийнята зміна розійшлася б зі
 * знімком, який і далі показують.
 */
export async function assertMonthOpen(
  branchId: number,
  month: string,
  message = "Місяць закрито — щоб змінювати, спершу відкрийте його",
) {
  const closed = await loadClose(branchId, month);
  if (closed) throw new ScopeError(message, 409);
}

/**
 * Гроші закритого місяця рахуються за датою оплати, а не за місяцем, за який
 * платили: жовтнева плата, внесена 30 вересня, — у готівці вересня. Тож оплату
 * з датою в закритому місяці не можна ні внести, ні видалити, навіть коли
 * місяць нарахування відкритий, — інакше знімок рахує гроші, яких уже немає,
 * а наступний місяць рахує їх удруге.
 */
export async function assertCashDateOpen(branchId: number, date: string) {
  await assertMonthOpen(
    branchId,
    date.slice(0, 7),
    "Дата оплати — у закритому місяці, його каса вже зафіксована. Оберіть дату у відкритому місяці або спершу відкрийте той місяць",
  );
}

export async function closeMonth(
  branchId: number,
  month: string,
  userId: number,
  snapshot: MonthSnapshot,
) {
  await getDb().transaction(async (tx) => {
    // Той самий ключ, що беруть виплати: поки одна з двох дій у роботі, друга
    // чекає, і знімок не розходиться з тим, що встигли записати.
    await lockFinancialMonth(tx, branchId, month);
    // Параметри — з тих самих сторінок, що й знімок. Для повторного закриття
    // вони вже рахувалися із заморожених ставок, тож лишаються тими самими;
    // додаються хіба що люди, які з'явилися в місяці власними записами.
    await saveMonthParams(tx, branchId, month, paramsFromSnapshot(snapshot));
    await tx
      .insert(monthCloses)
      .values({
        branchId,
        month: monthStart(month),
        data: JSON.stringify(snapshot),
        closedBy: userId,
      })
      // Повторне закриття не має перезаписувати знімок: тоді «закрити ще раз»
      // тихо оновило б минуле сьогоднішніми числами — рівно те, чого уникаємо.
      .onConflictDoNothing();
  });
}

/**
 * Відкриття знімає закриття, але не параметри: відкритий місяць і далі
 * рахується зі ставок і плат на момент закриття. Місяць, закритий до появи
 * параметрів, отримує їх зі свого знімка саме тут — поки знімок ще є.
 */
export async function openMonth(branchId: number, month: string) {
  await getDb().transaction(async (tx) => {
    await lockFinancialMonth(tx, branchId, month);
    const params = await loadMonthParams(branchId, month, tx);
    if (params) await saveMonthParams(tx, branchId, month, params);
    await tx
      .delete(monthCloses)
      .where(
        and(
          eq(monthCloses.branchId, branchId),
          eq(monthCloses.month, monthStart(month)),
        ),
      );
  });
}
