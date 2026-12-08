import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { monthCloses, monthParams } from "@/db/schema";
import type { FeeMode, SalaryType } from "./api-schemas";
import { monthStart } from "./period";

/**
 * Заморожені параметри місяця.
 *
 * Сторінки місяця рахуються з двох видів даних. Одні вже прив'язані до місяця
 * й самі по собі не змінюються: табель, заняття, вирахування, оплати, дні
 * поденних дітей, виплати. Інші — довідники, які живуть далі: ставки й тип
 * оплати працівника, плата й статус дитини, плата філії, і навіть кількість
 * робочих днів, якщо колись з'являться свята.
 *
 * Тут зберігається друга частина — така, якою її бачило закриття. З нею
 * місяць можна відкрити, дописати день у табель і закрити знову: зміниться
 * рівно цей день, а не все, що з того часу підняли в довідниках.
 *
 * Склад теж заморожений: працівник чи дитина, яких на закритті не було,
 * з'являються в минулому місяці лише тоді, коли в них там є власні записи.
 */
export type StaffParams = {
  salaryType: SalaryType;
  monthlyRate: number;
  dailyRate: number;
  lessonRate: number;
  vacationQuota: number;
  dayOffQuota: number;
  active: boolean;
};

export type ChildParams = {
  feeMode: FeeMode;
  /** Місячна плата. Для поденної дитини не використовується: її плата —
   *  дні місяця на `dailyRate`. */
  fee: number;
  dailyRate: number;
  left: boolean;
};

export type MonthParams = {
  workdays: number;
  /** За id працівника. */
  staff: Record<string, StaffParams>;
  /** За id дитини. */
  children: Record<string, ChildParams>;
};

type Executor = Pick<ReturnType<typeof getDb>, "select" | "insert">;

const num = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/**
 * Параметри з обчислених сторінок місяця — тих, що зберігає закриття.
 *
 * Береться саме з рядків, які людина бачила, а не з довідників напряму: так
 * склад і плати збігаються з показаним до одиниці. Тим самим шляхом
 * читаються й знімки, зроблені до появи параметрів: у них є все потрібне,
 * а чого бракує в найстаріших — підставляється так, як тоді й рахувалося.
 */
export function paramsFromSnapshot(snapshot: {
  payments?: unknown;
  staff?: unknown;
}): MonthParams {
  const staffPage = (snapshot.staff ?? {}) as {
    workdays?: number;
    rows?: Record<string, unknown>[];
  };
  const paymentsPage = (snapshot.payments ?? {}) as {
    rows?: Record<string, unknown>[];
  };

  const staff: MonthParams["staff"] = {};
  for (const row of staffPage.rows ?? []) {
    if (typeof row.id !== "number") continue;
    staff[row.id] = {
      salaryType: (row.salaryType as SalaryType) ?? "monthly",
      monthlyRate: num(row.monthlyRate),
      dailyRate: num(row.dailyRate),
      lessonRate: num(row.lessonRate),
      vacationQuota: num(row.vacationQuota),
      dayOffQuota: num(row.dayOffQuota),
      // До появи ознаки в знімок потрапляли лише ті, хто працював.
      active: row.active === undefined ? true : Boolean(row.active),
    };
  }

  const children: MonthParams["children"] = {};
  for (const row of paymentsPage.rows ?? []) {
    if (typeof row.id !== "number") continue;
    children[row.id] = {
      feeMode: row.feeMode === "daily" ? "daily" : "monthly",
      fee: num(row.fee),
      dailyRate: num(row.dailyRate),
      // До появи ознаки вибулі в знімок не потрапляли зовсім.
      left: Boolean(row.left),
    };
  }

  return { workdays: num(staffPage.workdays), staff, children };
}

/**
 * Параметри місяця: збережені, а якщо їх ще немає, але місяць закритий, —
 * зі знімка закриття. Друге — для місяців, закритих до появи параметрів:
 * так їх не треба переносити окремою міграцією.
 */
export async function loadMonthParams(
  branchId: number,
  month: string,
  db: Executor = getDb(),
): Promise<MonthParams | null> {
  const key = monthStart(month);
  const [saved] = await db
    .select({ data: monthParams.data })
    .from(monthParams)
    .where(and(eq(monthParams.branchId, branchId), eq(monthParams.month, key)));
  if (saved) return JSON.parse(saved.data) as MonthParams;

  const [closed] = await db
    .select({ data: monthCloses.data })
    .from(monthCloses)
    .where(and(eq(monthCloses.branchId, branchId), eq(monthCloses.month, key)));
  if (!closed) return null;
  try {
    return paramsFromSnapshot(JSON.parse(closed.data));
  } catch {
    // Пошкоджений знімок не має валити сторінку: місяць порахується наживо.
    return null;
  }
}

export async function saveMonthParams(
  db: Executor,
  branchId: number,
  month: string,
  params: MonthParams,
) {
  await db
    .insert(monthParams)
    .values({
      branchId,
      month: monthStart(month),
      data: JSON.stringify(params),
    })
    .onConflictDoUpdate({
      target: [monthParams.branchId, monthParams.month],
      set: { data: JSON.stringify(params), updatedAt: new Date() },
    });
}
