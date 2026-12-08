import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  branches,
  childMonthDays,
  children,
  groups,
  paymentReceipts,
  lessons,
  payments,
  staff,
  salaryPayments,
  staffAttendance,
  staffDeductions,
  transactions,
} from "@/db/schema";
import type {
  AttendanceKind,
  BirthdayDto,
  ChildPaymentsDto,
  ExpenseDto,
  SalaryRowDto,
  StaffRowDto,
} from "./api-schemas";
import { type MonthInfo, monthInfo, monthStart } from "./period";
import { initialsOf } from "./format";
import { loadMonthParams } from "./month-params";

export async function branchFee(branchId: number) {
  const [branch] = await getDb()
    .select({ monthlyFee: branches.monthlyFee })
    .from(branches)
    .where(eq(branches.id, branchId));
  return branch?.monthlyFee ?? 0;
}

/** Current children and any former children with payments in this billing month. */
export async function childrenWithPayments(
  branchId: number,
  month: string,
): Promise<ChildPaymentsDto[]> {
  const db = getDb();
  const billingMonth = monthStart(month);
  const [defaultFee, childRows, paymentRows, dayRows, params] = await Promise.all([
    branchFee(branchId),
    db
      .select({
        id: children.id,
        fullName: children.fullName,
        customFee: children.customFee,
        feeMode: children.feeMode,
        dailyRate: children.dailyRate,
        status: children.status,
        groupName: groups.name,
      })
      .from(children)
      .leftJoin(groups, eq(groups.id, children.groupId))
      .where(eq(children.branchId, branchId))
      .orderBy(asc(children.fullName)),
    db
      .select({
        id: payments.id,
        childId: payments.childId,
        purpose: payments.purpose,
        amount: payments.amount,
        method: payments.method,
        paidAt: payments.paidAt,
        note: payments.note,
        receiptName: paymentReceipts.fileName,
        receiptMime: paymentReceipts.mime,
        receiptSize: paymentReceipts.size,
      })
      .from(payments)
      .innerJoin(children, eq(children.id, payments.childId))
      // Приєднуємо лише метадані квитанції: сам вміст лишається в базі, поки
      // його не попросять, інакше кожне відкриття сторінки тягнуло б файли.
      .leftJoin(paymentReceipts, eq(paymentReceipts.paymentId, payments.id))
      .where(and(eq(payments.billingMonth, billingMonth), eq(children.branchId, branchId)))
      .orderBy(desc(payments.paidAt), desc(payments.id)),
    // Дні поденних дітей за цей місяць. Через `children`, бо філія в дитини,
    // а не в самому записі — так само, як в оплатах.
    db
      .select({ childId: childMonthDays.childId, days: childMonthDays.days })
      .from(childMonthDays)
      .innerJoin(children, eq(children.id, childMonthDays.childId))
      .where(
        and(
          eq(childMonthDays.month, billingMonth),
          eq(children.branchId, branchId),
        ),
      ),
    loadMonthParams(branchId, month),
  ]);

  const daysByChild = new Map(dayRows.map((row) => [row.childId, row.days]));
  // Місяць, який уже закривали, рахується з плат і складу на момент закриття,
  // а не з сьогоднішніх: інакше підвищена згодом плата переписала б минуле.
  const frozen = params?.children;

  // Вибуття не скасовує отримані гроші. Лишаємо рядок з історією оплат
  // за цей місяць, але не додаємо вибулим дітям нарахувань у місяцях без оплат.
  const paidChildIds = new Set(paymentRows.map((payment) => payment.childId));
  const inMonth = (child: (typeof childRows)[number]) => {
    if (paidChildIds.has(child.id)) return true;
    if (!frozen) return child.status !== "left";
    // Дитина, якої на закритті не було, у минулий місяць не потрапляє.
    const kept = frozen[child.id];
    return Boolean(kept && !kept.left);
  };
  return childRows.filter(inMonth).map((child) => {
    const kept = frozen?.[child.id];
    const history = paymentRows
      .filter((payment) => payment.childId === child.id)
      .map((payment) => ({
        id: payment.id,
        purpose: payment.purpose ?? "tuition",
        amount: payment.amount,
        method: payment.method,
        paidAt: payment.paidAt,
        note: payment.note ?? "",
        receipt: payment.receiptName
          ? {
              name: payment.receiptName,
              mime: payment.receiptMime ?? "application/octet-stream",
              size: payment.receiptSize ?? 0,
            }
          : null,
      }));
    const feeMode = kept?.feeMode ?? child.feeMode;
    const dailyRate = kept?.dailyRate ?? child.dailyRate;
    const daily = feeMode === "daily";
    // Поки дні не внесли, рядка немає — і нараховувати нема з чого. Нуль тут
    // означає саме «ще не рахували», а не «відходила нуль днів»: різницю
    // видно за `days`, яке лишається null.
    const days = daily ? daysByChild.get(child.id) ?? null : null;
    const fee = daily
      ? Math.round((days ?? 0) * dailyRate * 100) / 100
      : kept?.fee ?? child.customFee ?? defaultFee;
    const paid = history.filter((payment) => payment.purpose !== "entrance").reduce((sum, payment) => sum + payment.amount, 0);
    const entrancePaid = history.filter((payment) => payment.purpose === "entrance").reduce((sum, payment) => sum + payment.amount, 0);
    return {
      id: child.id,
      name: child.fullName,
      initials: initialsOf(child.fullName),
      group: child.groupName ?? "",
      fee,
      paid,
      entrancePaid,
      balance: Math.max(fee - paid, 0),
      status: (paid <= 0
        ? "Не сплачено"
        : paid < fee
          ? "Частково"
          : "Сплачено") as ChildPaymentsDto["status"],
      feeMode,
      dailyRate,
      days,
      history,
      left: kept ? kept.left : child.status === "left",
    };
  });
}

export function paymentsSummary(rows: ChildPaymentsDto[]) {
  const planned = rows.reduce((sum, row) => sum + row.fee, 0);
  const tuitionReceived = rows.reduce((sum, row) => sum + row.paid, 0);
  const received = tuitionReceived + rows.reduce((sum, row) => sum + (row.entrancePaid ?? 0), 0);
  return {
    planned,
    received,
    // Переплата однієї сім’ї не погашає борг іншої.
    balance: Math.round(rows.reduce((sum, row) => sum + Math.max(row.fee - row.paid, 0), 0) * 100) / 100,
    progress: planned ? Math.round((tuitionReceived / planned) * 100) : 0,
    paidCount: rows.filter((row) => row.status === "Сплачено").length,
    partialCount: rows.filter((row) => row.status === "Частково").length,
    unpaidCount: rows.filter((row) => row.status === "Не сплачено").length,
  };
}

/** Active staff with the month's attendance and the salary it accrues. */
export async function staffWithAttendance(
  branchId: number,
  month: string,
): Promise<{ info: MonthInfo; rows: StaffRowDto[] }> {
  const db = getDb();
  const calendarInfo = monthInfo(month);
  const firstDay = `${calendarInfo.month}-01`;

  const [currentStaff, attendanceRows, lessonRows, yearLeave, payoutRows, deductionRows, params] =
    await Promise.all([
    db
      .select({
        id: staff.id,
        fullName: staff.fullName,
        role: staff.role,
        phone: staff.phone,
        birthDate: staff.birthDate,
        branchName: branches.name,
        salaryType: staff.salaryType,
        monthlyRate: staff.monthlyRate,
        dailyRate: staff.dailyRate,
        lessonRate: staff.lessonRate,
        vacationQuota: staff.vacationQuota,
        dayOffQuota: staff.dayOffQuota,
        active: staff.active,
        // Лише ознака: сам знімок важить кілобайти й тут нікому не потрібен.
        hasPhoto: sql<boolean>`${staff.photo} is not null`,
      })
      .from(staff)
      .leftJoin(branches, eq(branches.id, staff.branchId))
      // Звільнених беремо теж і відсіюємо нижче — але лише тих, за ким у цьому
      // місяці нічого немає. Інакше людина, звільнена в жовтні, зникала б і з
      // вересня, забираючи з собою відпрацьовані дні й невиплачену зарплату.
      .where(eq(staff.branchId, branchId))
      .orderBy(asc(staff.id)),
    db
      .select()
      .from(staffAttendance)
      .where(
        sql`${staffAttendance.workDate} >= ${firstDay}::date
            and ${staffAttendance.workDate} < (${firstDay}::date + interval '1 month')`,
      )
      .orderBy(asc(staffAttendance.workDate)),
    db
      .select()
      .from(lessons)
      .where(
        sql`${lessons.workDate} >= ${firstDay}::date
            and ${lessons.workDate} < (${firstDay}::date + interval '1 month')`,
      )
      .orderBy(asc(lessons.workDate), asc(lessons.id)),
    db
      .select({
        staffId: staffAttendance.staffId,
        kind: staffAttendance.kind,
      })
      .from(staffAttendance)
      .where(
        sql`date_part('year', ${staffAttendance.workDate}) = date_part('year', ${firstDay}::date)
            and ${staffAttendance.kind} = 'vacation'`,
      ),
    db
      .select()
      .from(salaryPayments)
      .where(eq(salaryPayments.month, firstDay))
      .orderBy(asc(salaryPayments.paidAt), asc(salaryPayments.id)),
    db
      .select()
      .from(staffDeductions)
      .where(eq(staffDeductions.month, firstDay)),
    loadMonthParams(branchId, month),
  ]);

  // Місяць, який уже закривали, рахується зі ставок, типу оплати й робочих
  // днів на момент закриття. Сьогоднішні ставки його не стосуються: інакше
  // відкритий, щоб дописати день, місяць перерахувався б наново цілком.
  // Табель, заняття, вирахування й виплати беруться з бази як є — вони й так
  // прив'язані до місяця, а виплати за нього можуть з'являтися й після закриття.
  const frozen = params?.staff;
  const info: MonthInfo =
    params && params.workdays > 0
      ? { ...calendarInfo, workdays: params.workdays }
      : calendarInfo;
  const staffRows = currentStaff.map((person) => {
    const kept = frozen?.[person.id];
    return kept ? { ...person, ...kept } : person;
  });

  const rows = staffRows
    .filter(
      (person) =>
        // Хто на закритті не працював (або ще не працював), у минулий місяць
        // потрапляє лише тоді, коли має там власні записи.
        (frozen ? frozen[person.id]?.active === true : person.active) ||
        attendanceRows.some((row) => row.staffId === person.id) ||
        lessonRows.some((row) => row.staffId === person.id) ||
        payoutRows.some((row) => row.staffId === person.id) ||
        deductionRows.some((row) => row.staffId === person.id),
    )
    .map((person) => {
    const marks = Object.fromEntries(
      attendanceRows
        .filter((item) => item.staffId === person.id)
        .map((item) => [item.workDate, item.kind]),
    ) as StaffRowDto["marks"];
    const values = Object.values(marks);
    const countOf = (kind: AttendanceKind) =>
      values.filter((value) => value === kind).length;
    const workedDays = countOf("worked");
    const absentDays = countOf("absent");
    const vacationDays = countOf("vacation");
    const dayOffDays = countOf("day_off");
    // Paid leave is paid as if worked, so it feeds the monthly and daily rates.
    const paidDays = workedDays + vacationDays + dayOffDays;

    // Vacation is an annual entitlement, so its usage spans the whole year;
    // paid days off reset every month, so `dayOffDays` already is their usage.
    const vacationUsedYear = yearLeave.filter(
      (row) => row.staffId === person.id,
    ).length;

    const personLessons: StaffRowDto["lessons"] = {};
    for (const lesson of lessonRows) {
      if (lesson.staffId !== person.id) continue;
      (personLessons[lesson.workDate] ??= []).push({
        id: lesson.id,
        note: lesson.note ?? "",
      });
    }
    const lessonCount = Object.values(personLessons).reduce(
      (sum, day) => sum + day.length,
      0,
    );

    const grossSalary =
      person.salaryType === "monthly"
        ? Math.round((person.monthlyRate / info.workdays) * paidDays * 100) / 100
        : person.salaryType === "lesson"
          ? Math.round(person.lessonRate * lessonCount * 100) / 100
          : person.salaryType === "base_lesson"
            ? // Ставка додається як є, не ділиться на робочі дні: це доплата
              // до занять, а не місячний оклад.
              Math.round(
                (person.monthlyRate + person.lessonRate * lessonCount) * 100,
              ) / 100
            : person.dailyRate * paidDays;

    // Вирахування за місяць віднімається від нарахованого. Далі все — залишок,
    // борг, фінанси, звіти, знімок закритого місяця — бачить уже суму після
    // нього, тож рахувати його ще десь не треба. Нижче нуля не опускаємо:
    // вирахування не робить працівника винним садочку.
    const deductionRow = deductionRows.find((row) => row.staffId === person.id);
    const deduction = deductionRow?.amount ?? 0;
    const salary = Math.max(
      0,
      Math.round((grossSalary - deduction) * 100) / 100,
    );

    const payouts = payoutRows
      .filter((row) => row.staffId === person.id)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        amount: row.amount,
        method: row.method,
        paidAt: row.paidAt,
        note: row.note ?? "",
      }));
    const sumKind = (kind: "advance" | "salary") =>
      payouts
        .filter((row) => row.kind === kind)
        .reduce((sum, row) => sum + row.amount, 0);
    const paidOut = {
      advance: sumKind("advance"),
      salary: sumKind("salary"),
      total: payouts.reduce((sum, row) => sum + row.amount, 0),
    };

    return {
      id: person.id,
      name: person.fullName,
      role: person.role,
      phone: person.phone ?? "",
      birthDate: person.birthDate,
      branch: person.branchName ?? "",
      active: person.active,
      salaryType: person.salaryType,
      monthlyRate: person.monthlyRate,
      dailyRate: person.dailyRate,
      lessonRate: person.lessonRate,
      vacationQuota: person.vacationQuota,
      dayOffQuota: person.dayOffQuota,
      workedDays,
      absentDays,
      vacationDays,
      dayOffDays,
      paidDays,
      vacationUsedYear,
      lessons: personLessons,
      lessonCount,
      hasPhoto: Boolean(person.hasPhoto),
      grossSalary,
      deduction,
      deductionNote: deductionRow?.note ?? "",
      salary,
      payouts,
      paidOut,
      remaining: Math.round((salary - paidOut.total) * 100) / 100,
      marks,
    };
  });

  return { info, rows };
}

/** Hand-entered income and expenses for the month, newest first. */
export async function monthExpenses(
  branchId: number,
  month: string,
): Promise<ExpenseDto[]> {
  const firstDay = monthStart(month);
  const rows = await getDb()
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.branchId, branchId),
        sql`${transactions.occurredAt} >= ${firstDay}::date
            and ${transactions.occurredAt} < (${firstDay}::date + interval '1 month')`,
      ),
    )
    .orderBy(desc(transactions.occurredAt), desc(transactions.id));

  return rows.map((row) => ({
    id: row.id,
    direction: row.direction,
    category: row.category,
    amount: row.amount,
    method: row.method,
    occurredAt: row.occurredAt,
    note: row.note ?? "",
  }));
}

/** Salary rows for a payroll month: what each person earned and how much of
 *  it has been handed over. Grouped by the month being settled, not by when
 *  the cash left, so this page never contradicts the staff timesheet. */
export async function salaryProgress(
  branchId: number,
  month: string,
): Promise<SalaryRowDto[]> {
  const { rows } = await staffWithAttendance(branchId, month);
  return rows
    .map((person) => ({
      id: person.id,
      name: person.name,
      role: person.role,
      accrued: person.salary,
      paid: person.paidOut.total,
      remaining: person.remaining,
      payouts: person.payouts,
      progress: person.salary
        ? Math.min(100, Math.round((person.paidOut.total / person.salary) * 100))
        : person.paidOut.total > 0
          ? 100
          : 0,
    }))
    .sort((a, b) => b.remaining - a.remaining);
}

/** Birthdays falling today or within the next `days` days, children and staff
 *  together. Anchored to the server's date rather than the selected month,
 *  because "upcoming" only ever means upcoming from now. */
export async function upcomingBirthdays(
  branchId: number,
  days = 3,
): Promise<BirthdayDto[]> {
  const db = getDb();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Formatted from local parts, not toISOString: east of UTC the latter turns
  // local midnight into the previous day and shifts the whole window.
  const localIso = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
      date.getDate(),
    ).padStart(2, "0")}`;

  // Build the window explicitly so a turn of the year or month needs no
  // special case: each target is just a concrete date.
  const window = Array.from({ length: days + 1 }, (_, offset) => {
    const date = new Date(today);
    date.setDate(today.getDate() + offset);
    const iso = localIso(date);
    return { offset, date, iso, key: iso.slice(5) };
  });
  const keys = window.map((item) => item.key);

  const [childRows, staffRows] = await Promise.all([
    db
      .select({
        id: children.id,
        name: children.fullName,
        birthDate: children.birthDate,
        detail: groups.name,
      })
      .from(children)
      .leftJoin(groups, eq(groups.id, children.groupId))
      .where(
        and(
          eq(children.branchId, branchId),
          ne(children.status, "left"),
          inArray(sql`to_char(${children.birthDate}, 'MM-DD')`, keys),
        ),
      ),
    db
      .select({
        id: staff.id,
        name: staff.fullName,
        birthDate: staff.birthDate,
        detail: staff.role,
      })
      .from(staff)
      .where(
        and(
          eq(staff.branchId, branchId),
          eq(staff.active, true),
          inArray(sql`to_char(${staff.birthDate}, 'MM-DD')`, keys),
        ),
      ),
  ]);

  const build = (
    kind: BirthdayDto["kind"],
    rows: { id: number; name: string; birthDate: string | null; detail: string | null }[],
  ): BirthdayDto[] =>
    rows.flatMap((row) => {
      if (!row.birthDate) return [];
      const slot = window.find(
        (item) => item.key === row.birthDate!.slice(5, 10),
      );
      if (!slot) return [];
      const bornYear = Number(row.birthDate.slice(0, 4));
      const turning = slot.date.getFullYear() - bornYear;
      return [
        {
          kind,
          id: row.id,
          name: row.name,
          date: slot.iso,
          daysAway: slot.offset,
          turning: Number.isFinite(turning) && turning > 0 ? turning : null,
          detail: row.detail ?? "",
        },
      ];
    });

  return [...build("child", childRows), ...build("staff", staffRows)].sort(
    (a, b) => a.daysAway - b.daysAway || a.name.localeCompare(b.name, "uk"),
  );
}
