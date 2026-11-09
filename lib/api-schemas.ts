import { z } from "zod";

// Номер місяця й дня перевіряються тут, а не лише за довжиною: «2026-13»
// проходило б формат, а далі ставало б або датою, яку відкидає Postgres,
// або місяцем, за яким перевірка закриття шукає невідомо що.
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const month = z.string().regex(MONTH, "Очікується місяць у форматі YYYY-MM");
const day = z.string().regex(DAY, "Очікується дата у форматі YYYY-MM-DD");
const id = z.number({ error: "Не вказано запис" }).int().positive("Некоректний запис");
const amount = z.coerce.number().nonnegative();

export const childStatusValues = ["active", "paused", "left"] as const;
export const feeModeValues = ["monthly", "daily"] as const;
export type FeeMode = (typeof feeModeValues)[number];
export const paymentMethodValues = ["cash", "iban", "card"] as const;
export const salaryTypeValues = [
  "monthly",
  "daily",
  "lesson",
  "base_lesson",
] as const;
export const salaryKindValues = ["advance", "salary"] as const;
export const waitlistStatusValues = [
  "waiting",
  "invited",
  "enrolled",
  "declined",
] as const;
export const userRoleValues = [
  "superadmin",
  "admin",
  "manager",
  "teacher",
] as const;
export type UserRole = (typeof userRoleValues)[number];
export const colorThemeValues = ["green", "blue", "red", "yellow"] as const;
export type ColorTheme = (typeof colorThemeValues)[number];
export const attendanceKindValues = [
  "worked",
  "absent",
  "vacation",
  "day_off",
] as const;

// ------------------------------------------------------------------- birthdays

/** Свято дня народження: дитина, день, початок і тривалість. */
const partyFields = {
  childId: id,
  date: day,
  startTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Вкажіть час у форматі ГГ:ХХ"),
  durationMinutes: z.coerce
    .number()
    .int()
    .min(15, "Свято триває щонайменше 15 хвилин")
    .max(720, "Свято не може тривати довше 12 годин"),
  note: z.string().trim().max(200).default(""),
};

export const birthdayRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("party_add"), ...partyFields }),
  z.object({ kind: z.literal("party_update"), partyId: id, ...partyFields }),
  z.object({ kind: z.literal("party_remove"), partyId: id }),
], { error: "Невідома дія" });

/** Іменинник місяця: день народження цього року й скільки виповнюється. */
export type BirthdayChildDto = {
  childId: number;
  name: string;
  groupName: string;
  /** Дата дня народження в показаному місяці, YYYY-MM-DD. */
  date: string;
  /** Скільки років виповнюється; null, якщо рік народження не вказано. */
  turns: number | null;
};

export type BirthdayPartyDto = {
  id: number;
  childId: number;
  childName: string;
  date: string;
  startTime: string;
  durationMinutes: number;
  note: string;
};

export type BirthdayCalendarDto = {
  month: string;
  birthdays: BirthdayChildDto[];
  parties: BirthdayPartyDto[];
  /** Діти, яким можна запланувати свято, — чинний склад філії. */
  children: { id: number; name: string }[];
  error?: string;
};

// ---------------------------------------------------------------- kindergarten

export const relativeInput = z.object({
  /** Наявний родич; без нього — новий. Потрібен, щоб правка власника, який
   *  телефонів не бачить, не стерла їх. */
  id: id.optional(),
  name: z.string().trim().min(1),
  note: z.string().trim().default("Родич"),
  phone: z.string().trim().default(""),
});

export const childInput = z.object({
  fullName: z.string().trim().min(1, "Ім’я обов’язкове"),
  birthDate: day.nullable().default(null),
  groupName: z.string().trim().min(1, "Оберіть групу"),
  fee: amount,
  /** `daily` — платить за відходжені дні, і місячна плата до неї не
   *  застосовується; `fee` у такої дитини лишається, але не нараховується. */
  feeMode: z.enum(feeModeValues, { error: "Невідомий вид оплати" }).default("monthly"),
  dailyRate: amount.default(0),
  /** Коли дитина зарахована й коли вибула; null — «невідомо», і тоді дитина
   *  рахується в будь-якому періоді. */
  enrolledAt: day.nullable().default(null),
  leftAt: day.nullable().default(null),
  status: z
    .enum(childStatusValues, { error: "Невідомий статус дитини" })
    .default("active"),
  relatives: z.array(relativeInput).default([]),
});

const unknownAction = { error: "Невідома дія" };

export const kindergartenRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("group"),
    name: z.string().trim().min(1, "Назва обов’язкова"),
    ageRange: z.string().trim().default("3–4 роки"),
  }),
  z.object({
    kind: z.literal("update_group"),
    groupId: id,
    name: z.string().trim().min(1, "Назва обов’язкова"),
    ageRange: z.string().trim().default("3–4 роки"),
  }),
  z.object({
    // Список приходить цілком, а не по одному: так знімається питання, що
    // робити з тим, кого зняли, і два одночасні збереження не змішуються.
    kind: z.literal("group_staff"),
    groupId: id,
    staffIds: z.array(id).default([]),
  }),
  z.object({ kind: z.literal("child"), child: childInput }),
  z.object({
    kind: z.literal("update_child"),
    childId: id,
    child: childInput,
  }),
  // Лише для власника й лише для дитини без оплат — див. маршрут.
  z.object({ kind: z.literal("delete_child"), childId: id }),
], unknownAction);

export type RelativeInput = z.infer<typeof relativeInput>;
export type ChildInput = z.infer<typeof childInput>;

/** Data-URL знімка з браузера — аватарка користувача чи фото працівника.
 *  Розмір обмежений тут, а не лише у формі: поле лежить у рядку таблиці, і
 *  мегабайтний знімок роздув би кожну вибірку, навіть коли він нікому не
 *  потрібен. */
const imageDataUrl = z
  .string()
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, {
    error: "Підтримуються PNG, JPEG і WebP",
  })
  .max(400_000, "Зображення завелике");

// -------------------------------------------------------------------- payments

/** Файл із браузера: data-URL, ім'я та тип. Розмір обмежений і тут, не лише
 *  у формі — інакше в базу лягло б усе, що зміг прочитати браузер. */
const receiptFile = z.object({
  name: z.string().trim().min(1).max(200),
  dataUrl: z
    .string()
    .regex(/^data:(image\/(png|jpeg|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/, {
      error: "Підтримуються зображення (PNG, JPEG, WebP) і PDF",
    })
    .max(4_000_000, "Файл завеликий — до 3 МБ"),
});

export const paymentRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("add"),
    childId: id,
    month,
    amount: z.coerce.number().positive("Сума має бути більшою за нуль"),
    method: z.enum(paymentMethodValues, { error: "Невідомий спосіб оплати" }),
    purpose: z.enum(["tuition", "entrance"]).default("tuition"),
    paidAt: day.optional(),
    receipt: receiptFile.nullable().default(null),
    /** Примітка до оплати: хто приніс, за що, звідки гроші. */
    note: z.string().trim().max(200).default(""),
  }),
  /** Примітку можна дописати й до вже внесеної оплати; порожня — прибрати. */
  z.object({
    kind: z.literal("note_set"),
    paymentId: id,
    month,
    note: z.string().trim().max(200).default(""),
  }),
  z.object({
    kind: z.literal("receipt_set"),
    paymentId: id,
    month,
    receipt: receiptFile,
  }),
  z.object({ kind: z.literal("receipt_remove"), paymentId: id, month }),
  z.object({
    kind: z.literal("remove"),
    paymentId: id,
    /** Місяць потрібен, щоб повернути знімок тієї самої сторінки. */
    month,
  }),
  z.object({
    /** Скільки днів дитина відходила за місяць — для поденної оплати. */
    kind: z.literal("days_set"),
    childId: id,
    month,
    /** null — прибрати внесене: дитина повертається до стану «дні ще не
     *  рахували», а не до нуля відходжених днів. Різниця видима: у першому
     *  випадку нараховувати ще нічого, у другому нараховано рівно нуль. */
    days: z.coerce
      .number()
      .int()
      .min(0, "Днів не може бути менше нуля")
      .max(31, "У місяці не буває більше 31 дня")
      .nullable(),
  }),
], unknownAction);

// ----------------------------------------------------------------------- staff

const rateFields = {
  salaryType: z.enum(salaryTypeValues).default("monthly"),
  monthlyRate: amount.default(0),
  dailyRate: amount.default(0),
  lessonRate: amount.default(0),
  vacationQuota: z.coerce.number().int().min(0).max(365).default(0),
  dayOffQuota: z.coerce.number().int().min(0).max(31).default(0),
};

/** Виплати правлять із двох місць — «Колектив» і «Доходи й витрати», — тож
 *  дії описані один раз і входять в обидві схеми. */
const payoutActions = [
  z.object({
    kind: z.literal("payout_add"),
    staffId: id,
    payoutKind: z.enum(salaryKindValues, { error: "Оберіть аванс або зарплату" }),
    amount: z.coerce.number().positive("Сума має бути більшою за нуль"),
    method: z.enum(paymentMethodValues, { error: "Невідомий спосіб оплати" }),
    paidAt: day,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
    /** Місяць роботи, за який платять. Окремо від `month`: той лише каже, з
     *  якої сторінки прийшов запит, і сам по собі нічого не вирішує. */
    payrollMonth: month.optional(),
  }),
  z.object({
    kind: z.literal("payout_update"),
    payoutId: id,
    payoutKind: z.enum(salaryKindValues, { error: "Оберіть аванс або зарплату" }),
    amount: z.coerce.number().positive("Сума має бути більшою за нуль"),
    method: z.enum(paymentMethodValues, { error: "Невідомий спосіб оплати" }),
    paidAt: day,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
    /** Виправлений місяць роботи. Без нього лишається той, що був. */
    payrollMonth: month.optional(),
  }),
  z.object({
    kind: z.literal("payout_remove"),
    payoutId: id,
    month: month.optional(),
  }),
] as const;

export const staffRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("attendance"),
    staffId: id,
    date: day,
    state: z.enum([...attendanceKindValues, "unmarked"]),
    month: month.optional(),
  }),
  z.object({
    kind: z.literal("update_staff"),
    staffId: id,
    name: z.string().trim().min(1, "Ім’я обов’язкове"),
    role: z.string().trim().default("Вихователь"),
    phone: z.string().trim().max(40).default(""),
    birthDate: day.nullable().default(null),
    month: month.optional(),
    ...rateFields,
  }),
  z.object({
    kind: z.literal("staff"),
    name: z.string().trim().min(1, "Ім’я обов’язкове"),
    role: z.string().trim().default("Вихователь"),
    phone: z.string().trim().max(40).default(""),
    birthDate: day.nullable().default(null),
    month: month.optional(),
    ...rateFields,
  }),
  z.object({
    kind: z.literal("lesson_add"),
    staffId: id,
    date: day,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
  }),
  z.object({
    kind: z.literal("lesson_note"),
    lessonId: id,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
  }),
  z.object({
    kind: z.literal("lesson_remove"),
    lessonId: id,
    month: month.optional(),
  }),
  /** Фото працівника: поставити чи прибрати. */
  z.object({
    kind: z.literal("photo_set"),
    staffId: id,
    dataUrl: imageDataUrl,
    month: month.optional(),
  }),
  z.object({
    kind: z.literal("photo_clear"),
    staffId: id,
    month: month.optional(),
  }),
  /** Вирахування за місяць роботи `month`. 0 — прибрати. */
  z.object({
    kind: z.literal("deduction_set"),
    staffId: id,
    amount: amount,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
  }),
  // Власник або керуючий. Без жодного запису працівника стирає зовсім, а з
  // записами — звільняє, щоб минулі місяці й каса лишились цілими.
  z.object({
    kind: z.literal("remove_staff"),
    staffId: id,
    month: month.optional(),
  }),
  ...payoutActions,
], unknownAction);

// ---------------------------------------------------------------- transactions

export const transactionRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("add"),
    direction: z.enum(["expense", "income"]).default("expense"),
    category: z.string().trim().min(1, "Вкажіть категорію").max(60),
    amount: z.coerce.number().positive("Сума має бути більшою за нуль"),
    method: z.enum(paymentMethodValues, { error: "Невідомий спосіб оплати" }),
    occurredAt: day,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
  }),
  z.object({
    kind: z.literal("remove"),
    transactionId: id,
    month: month.optional(),
  }),
  /**
   * Скільки грошей було в касі на задану дату.
   *
   * Вивести це з операцій неможливо: до першого запису в системі каса вже була
   * не порожня. Тому залишок вносять руками, і доходом він не стає.
   */
  z.object({
    kind: z.literal("opening_set"),
    method: z.enum(paymentMethodValues, { error: "Невідомий спосіб оплати" }),
    // Нуль дозволений: «на цю дату готівки не було» — теж відповідь.
    amount: z.coerce.number().min(0, "Залишок не може бути відʼємним"),
    asOf: day,
    note: z.string().trim().max(200).default(""),
    month: month.optional(),
  }),
  ...payoutActions,
], unknownAction);

// ------------------------------------------------------------------ month close

export const monthCloseRequest = z.object({
  month,
  action: z.enum(["close", "open"], { error: "Невідома дія" }),
});

/**
 * Що варто побачити перед закриттям місяця: після нього нічого з цього вже не
 * виправити, не відкривши місяць знову. Це попередження, а не заборона, — борг
 * батьків чи решта зарплати цілком можуть законно лишитися на наступний місяць.
 */
export type MonthCloseCheck = {
  month: string;
  /** Діти, за якими лишився борг за місяць. */
  unpaid: {
    count: number;
    total: number;
    rows: { id: number; name: string; group: string; balance: number }[];
  };
  /** Нараховане за цей місяць роботи, але ще не видане. */
  salary: {
    count: number;
    total: number;
    rows: { id: number; name: string; remaining: number }[];
  };
  /** Каса за місяць по кожному способу оплати. */
  methods: MethodTotals[];
};

/** Стан місяця — приходить у кожному знімку сторінки місяця. */
export type MonthCloseState = {
  closed: boolean;
  /** ISO-час закриття; null, поки місяць відкритий. */
  closedAt: string | null;
};

// -------------------------------------------------------------------- waitlist

const waitlistEntry = {
  childName: z.string().trim().min(1, "Вкажіть ім’я дитини").max(120),
  childBirthDate: day.nullable().default(null),
  parentName: z.string().trim().min(1, "Вкажіть ім’я контактної особи").max(120),
  /** Обов’язковий; порожнім приходить лише від власника, який телефону не
   *  бачить, — тоді лишається збережений. Перевіряє маршрут. */
  parentPhone: z.string().trim().max(40).default(""),
  parentEmail: z.string().trim().max(120, "Пошта задовга — до 120 символів").default(""),
  /** null = no preference */
  preferredGroupId: id.nullable().default(null),
  desiredFrom: month.nullable().default(null),
  note: z.string().trim().max(400, "Примітка задовга — до 400 символів").default(""),
};

const year = z.coerce
  .number({ error: "Вкажіть рік" })
  .int()
  .min(1990, "Рік має бути не раніший за 1990")
  .max(2100, "Рік має бути не пізніший за 2100");

const categoryFields = {
  name: z.string().trim().min(1, "Назва категорії обов’язкова"),
  fromYear: year,
  toYear: year,
};

export const waitlistRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("enroll"), entryId: id, groupId: id, enrolledAt: z.iso.date(), entry: z.object(waitlistEntry).optional() }),
  z.object({ kind: z.literal("add"), ...waitlistEntry }),
  z.object({ kind: z.literal("update"), entryId: id, ...waitlistEntry }),
  z.object({
    kind: z.literal("status"),
    entryId: id,
    status: z.enum(waitlistStatusValues, { error: "Невідомий статус" }),
  }),
  z.object({ kind: z.literal("remove"), entryId: id }),
  z.object({ kind: z.literal("category_add"), ...categoryFields }),
  z.object({
    kind: z.literal("category_update"),
    categoryId: id,
    ...categoryFields,
  }),
  z.object({ kind: z.literal("category_remove"), categoryId: id }),
], unknownAction);

// -------------------------------------------------------------------- branches

export const branchRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    name: z.string().trim().min(1, "Назва філії обов’язкова").max(80),
    address: z.string().trim().max(200).default(""),
    monthlyFee: z.coerce.number().nonnegative().default(0),
  }),
  z.object({
    kind: z.literal("rename"),
    branchId: id,
    name: z.string().trim().min(1, "Назва філії обов’язкова").max(80),
    address: z.string().trim().max(200).default(""),
    monthlyFee: z.coerce.number().nonnegative().default(0),
  }),
  z.object({
    kind: z.literal("assign"),
    userId: id,
    /** null hands the person back to the owner role. */
    branchId: id.nullable().default(null),
  }),
], unknownAction);

// ------------------------------------------------------------------- responses

/** Працівник, закріплений за групою. Посада — та сама, що в його картці:
 *  окремої копії немає, щоб вона не розходилася з нею. */
export type GroupStaffDto = { id: number; name: string; role: string };

export type GroupDto = {
  id: number;
  name: string;
  ageRange: string;
  childCount: number;
  icon: string;
  color: string;
  staff: GroupStaffDto[];
};

export type RelativeDto = {
  /** Є в наявних родичів; у щойно доданих у формі — ще ні. */
  id?: number;
  name: string;
  note: string;
  /** Порожній, коли телефони приховано від того, хто дивиться. */
  phone: string;
};

export type ChildDto = {
  id: number;
  fullName: string;
  initials: string;
  ageLabel: string;
  birthDate: string | null;
  groupName: string;
  fee: number;
  feeLabel: string;
  customFee: boolean;
  feeMode: FeeMode;
  dailyRate: number;
  status: (typeof childStatusValues)[number];
  enrolledAt: string | null;
  leftAt: string | null;
  /** Дитина вибула раніше цього місяця, тобто до складу садочка вже не
   *  належить. Рахує сервер: місяць там визначає той самий часовий пояс, що й
   *  усюди, а не годинник браузера. */
  former: boolean;
  relatives: RelativeDto[];
};

export type KindergartenSnapshot = {
  groups: GroupDto[];
  children: ChildDto[];
  /** Працівники філії — з них обирають, кого закріпити за групою. */
  staff: GroupStaffDto[];
  /** Базова місячна плата філії — те, що форма нової дитини має підставляти
   *  за замовчуванням замість якогось узятого зі стелі числа. */
  monthlyFee: number;
  /** Власник телефонів батьків не бачить — сервер їх і не віддає. */
  phonesHidden: boolean;
};

export type PaymentMethod = (typeof paymentMethodValues)[number];

/** Прикріплена квитанція. Сам вміст сюди не потрапляє — його віддає
 *  `/api/receipt/{paymentId}`, коли квитанцію справді відкривають. */
export type ReceiptDto = { name: string; mime: string; size: number };

export type PaymentEntry = {
  purpose?: "tuition" | "entrance";
  id: number;
  amount: number;
  method: PaymentMethod;
  paidAt: string;
  receipt: ReceiptDto | null;
  /** Примітка; порожній рядок — немає. */
  note?: string;
};

export type ChildPaymentsDto = {
  entrancePaid?: number;
  id: number;
  name: string;
  initials: string;
  group: string;
  /** Нараховано за місяць. При поденній оплаті — `days × dailyRate`, і поки
   *  дні не внесли, це нуль. */
  fee: number;
  paid: number;
  balance: number;
  status: "Сплачено" | "Частково" | "Не сплачено";
  feeMode: FeeMode;
  dailyRate: number;
  /** Внесені дні місяця; null — ще не вносили. Для місячної оплати завжди
   *  null: сторінка за цим і розрізняє, кому показувати поле з днями. */
  days: number | null;
  history: PaymentEntry[];
  /** Дитина вибула — у місяці вона лише через оплату за нього. Відсутнє в
   *  знімках, закритих до появи позначки. */
  left?: boolean;
};

export type PaymentsSummary = {
  planned: number;
  received: number;
  balance: number;
  progress: number;
  paidCount: number;
  partialCount: number;
  unpaidCount: number;
};

export type PaymentsSnapshot = {
  /** Місяць закритий — сторінка показує знімок і не дає його правити. */
  closed?: boolean;
  closedAt?: string | null;
  month: string;
  rows: ChildPaymentsDto[];
  summary: PaymentsSummary;
  error?: string;
};

export type SalaryType = (typeof salaryTypeValues)[number];

export type LessonDto = { id: number; note: string };

export type SalaryKind = (typeof salaryKindValues)[number];
export type AttendanceKind = (typeof attendanceKindValues)[number];

export type PayoutDto = {
  id: number;
  kind: SalaryKind;
  amount: number;
  method: PaymentMethod;
  paidAt: string;
  note: string;
};

export type StaffRowDto = {
  id: number;
  name: string;
  role: string;
  phone: string;
  birthDate: string | null;
  branch: string;
  /** Звільнений лишається в місяці, де за ним є записи чи невиплачене. */
  active: boolean;
  salaryType: SalaryType;
  monthlyRate: number;
  dailyRate: number;
  lessonRate: number;
  /** Paid vacation allowed per calendar year. */
  vacationQuota: number;
  /** Paid days off allowed per month. */
  dayOffQuota: number;
  workedDays: number;
  absentDays: number;
  vacationDays: number;
  dayOffDays: number;
  /** worked + paid leave — what the monthly and daily rates are applied to. */
  paidDays: number;
  /** Vacation already taken this calendar year, against `vacationQuota`.
   *  Paid days off are monthly, so `dayOffDays` is their usage. */
  vacationUsedYear: number;
  /** Lessons taught in the month, keyed by "YYYY-MM-DD". */
  lessons: Record<string, LessonDto[]>;
  lessonCount: number;
  /** Чи є фото — саме знімок їде окремим запитом на /api/staff-photo/{id}. */
  hasPhoto: boolean;
  /** Нараховано за табелем і ставкою, до вирахувань. */
  grossSalary: number;
  /** Вирахування за цей місяць роботи; 0 — немає. */
  deduction: number;
  deductionNote: string;
  /** Нараховано за місяць після вирахування — саме це й належить виплатити. */
  salary: number;
  /** What has actually been handed over for that month. */
  payouts: PayoutDto[];
  paidOut: { advance: number; salary: number; total: number };
  /** accrued − paid out; negative means overpaid. */
  remaining: number;
  marks: Record<string, AttendanceKind>;
};

export type CalendarDay = { day: number; date: string; weekend: boolean };

/** Someone whose birthday falls today or within the next few days. */
export type BirthdayDto = {
  kind: "child" | "staff";
  id: number;
  name: string;
  /** Occurrence being celebrated, "YYYY-MM-DD". */
  date: string;
  /** 0 = today. */
  daysAway: number;
  /** Age they turn, or null when the year of birth is unknown. */
  turning: number | null;
  /** Group for a child, role for a staff member. */
  detail: string;
};

export type StaffSnapshot = {
  /** Місяць закритий — сторінка показує знімок і не дає його правити. */
  closed?: boolean;
  closedAt?: string | null;
  /** Посади філії разом із заготовками ставки й лімітів. */
  jobTitles: JobTitleDto[];
  month: string;
  calendar: CalendarDay[];
  workdays: number;
  rows: StaffRowDto[];
  summary: {
    staffCount: number;
    workedDays: number;
    absentDays: number;
    lessonCount: number;
    vacationDays: number;
    dayOffDays: number;
    /** Accrued for the month. */
    salaryTotal: number;
    /** Handed over for the month. */
    paidOutTotal: number;
  };
  error?: string;
};

/** A hand-entered expense or other income. */
export type ExpenseDto = {
  /** Absent in historical closed snapshots means expense. */
  direction?: "expense" | "income";
  id: number;
  category: string;
  amount: number;
  method: PaymentMethod;
  occurredAt: string;
  note: string;
};

/** Скільки прийшло, пішло й лишилось окремо по кожному виду оплати. Витрата
 *  віднімається саме від доходів свого виду: готівка з готівки. */
export type MethodTotals = {
  method: PaymentMethod;
  /** Залишок на початок періоду; нуль, поки залишки не внесли. */
  opening: number;
  income: number;
  expense: number;
  /** Рух за період: доходи мінус витрати. */
  balance: number;
  /** Залишок на кінець: початок + доходи − витрати. */
  closing: number;
};

/** Скільки винні одному працівникові, з розкладом по місяцях роботи. */
export type StaffDebtDto = {
  staffId: number;
  name: string;
  role: string;
  /** Звільнені лишаються у списку, поки за ними числиться борг. */
  active: boolean;
  months: {
    month: string;
    accrued: number;
    paid: number;
    remaining: number;
    overpaid: number;
  }[];
  remaining: number;
  overpaid: number;
};

/** Salary progress for one person in the selected payroll month. */
export type SalaryRowDto = {
  id: number;
  name: string;
  role: string;
  accrued: number;
  paid: number;
  remaining: number;
  /** Виплати цього місяця — щоб їх можна було правити прямо тут. */
  payouts: PayoutDto[];
  /** Share of the accrued amount already handed over, 0–100. */
  progress: number;
};

/** Виплата зарплати, видана в цьому місяці, — за датою видачі, хоч би за
 *  який місяць роботи. Саме так її рахує витрата «видано зарплат», тож саме
 *  тут її й можна знайти, виправити чи видалити. */
export type SalaryPayoutDto = PayoutDto & {
  staffId: number;
  staffName: string;
  /** Місяць роботи, за який виплата, у вигляді YYYY-MM. */
  payrollMonth: string;
};

export type CategoryTotal = {
  category: string;
  amount: number;
  share: number;
};

export type FinanceSnapshot = {
  /** Місяць закритий — сторінка показує знімок і не дає його правити. */
  closed?: boolean;
  closedAt?: string | null;
  month: string;
  rows: ExpenseDto[];
  salaryRows: SalaryRowDto[];
  /** Відсутнє в знімках, закритих до появи цього списку. */
  salaryPayouts?: SalaryPayoutDto[];
  summary: {
    otherIncome?: number;
    /** Parent payments plus other income. */
    income: number;
    /** Cash that left this month: salary handed over plus other expenses. */
    expense: { salary: number; other: number; total: number };
    /** What the timesheet accrued this month, for comparison with
     *  `expense.salary`. Not part of the balance. */
    salaryAccrued: number;
    /** Нараховано за цей місяць роботи, але ще не видано. */
    salaryRemaining: number;
    /** Борг по зарплаті за всі місяці, не лише за цей. */
    salaryDebtTotal: number;
    /** Видано понад нараховане; борг цим не гаситься. */
    salaryOverpaidTotal: number;
    /** Рух коштів за період: доходи мінус витрати. Це не залишок каси. */
    balance: number;
    /** Залишок на кінець періоду, якщо початкові залишки внесені. */
    closing: number;
    /** Поки залишки не внесені, сторінка називає це рухом коштів. */
    openingKnown: boolean;
    /** Дата, на яку внесені початкові залишки. */
    openingSince: string | null;
  };
  /** Борг по зарплаті за всіма місяцями, по кожному працівникові. */
  debt: StaffDebtDto[];
  /** Expense structure, salary included, shares relative to total expenses. */
  categories: CategoryTotal[];
  /** Доходи, витрати й залишок окремо по кожному виду оплати. */
  methods: MethodTotals[];
  error?: string;
};

export type WaitlistStatus = (typeof waitlistStatusValues)[number];

export type WaitlistEntryDto = {
  enrolledChildId?: number | null;
  id: number;
  childName: string;
  childBirthDate: string | null;
  ageLabel: string;
  parentName: string;
  parentPhone: string;
  parentEmail: string;
  preferredGroupId: number | null;
  preferredGroupName: string;
  /** "YYYY-MM" the family wants to start from, or null. */
  desiredFrom: string | null;
  status: WaitlistStatus;
  note: string;
  createdAt: string;
};

/** Вікова категорія черги: назва й діапазон років народження, обидва включно. */
export type AgeCategoryDto = {
  id: number;
  name: string;
  fromYear: number;
  toYear: number;
};

export type WaitlistSnapshot = {
  rows: WaitlistEntryDto[];
  groups: { id: number; name: string }[];
  /** Від найстарших дітей до наймолодших — у такому ж порядку йде й черга. */
  categories: AgeCategoryDto[];
  summary: Record<WaitlistStatus, number> & { total: number };
  /** Власник телефонів батьків не бачить — сервер їх і не віддає. */
  phonesHidden: boolean;
  error?: string;
};

// -------------------------------------------------------------------- settings

const theme = z.enum(colorThemeValues, { error: "Невідома кольорова схема" });

export const settingsRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("name"),
    userId: id,
    name: z.string().trim().min(1, "ПІБ обов’язкове").max(120),
  }),
  z.object({ kind: z.literal("personal_theme"), theme: theme.nullable() }),
  z.object({
    kind: z.literal("branch_theme"),
    branchId: id,
    /** null — прибрати власну схему філії й повернутись до типової. */
    theme: theme.nullable(),
  }),
  z.object({
    kind: z.literal("invite_create"),
    email: z.string().trim().toLowerCase().pipe(z.email("Некоректна пошта")),
    /** Філія обов'язкова: власник запрошує лише керуючих, а керуючий без
     *  філії не пройшов би resolveScope(). */
    branchId: z.number({ error: "Оберіть філію" }).int().positive("Оберіть філію"),
    days: z.coerce.number().int().min(1).max(30).default(7),
  }),
  z.object({ kind: z.literal("invite_revoke"), inviteId: id }),
  /** Зміна власного пароля — теж через лист, як і «забули пароль». */
  z.object({ kind: z.literal("password_change_request") }),
  /** Зміна пароля без листа: старий пароль підтверджує, що це власник акаунта. */
  z.object({
    kind: z.literal("password_change"),
    currentPassword: z.string().min(1, "Введіть старий пароль").max(200),
    newPassword: z
      .string()
      .min(8, "Новий пароль має бути щонайменше 8 символів")
      .max(200),
  }),
  z.object({
    kind: z.literal("avatar_set"),
    dataUrl: imageDataUrl,
  }),
  z.object({ kind: z.literal("avatar_clear") }),
  z.object({
    kind: z.literal("job_title_add"),
    name: z.string().trim().min(1, "Назва посади обов’язкова").max(80),
    /** null — у бібліотеку садочка (лише власник); інакше — у філію. */
    branchId: id.nullable().default(null),
  }),
  z.object({
    kind: z.literal("job_title_update"),
    titleId: id,
    salaryType: z.enum(salaryTypeValues).default("monthly"),
    rate: amount.default(0),
    lessonRate: amount.default(0),
    vacationQuota: z.coerce.number().int().min(0).max(365).default(0),
    dayOffQuota: z.coerce.number().int().min(0).max(31).default(0),
  }),
  z.object({ kind: z.literal("job_title_remove"), titleId: id }),
  /** Переносить бібліотеку садочка у філію, не чіпаючи вже наявних там. */
  z.object({ kind: z.literal("job_titles_apply"), branchId: id }),
  z.object({
    // Без id: власник перейменовує рівно свій садочок, і взятися чужому
    // номеру тут просто нізвідки.
    kind: z.literal("kindergarten_rename"),
    name: z.string().trim().min(1, "Назва садочка обов’язкова").max(120),
  }),
  z.object({
    kind: z.literal("branch_details"),
    branchId: id,
    name: z.string().trim().min(1, "Назва філії обов’язкова").max(120),
    address: z.string().trim().max(200).default(""),
  }),
  /** Базова плата — окремо від назви й адреси: її міняє й керуючий своєї
   *  філії, а назву й адресу — лише власник. */
  z.object({
    kind: z.literal("branch_fee"),
    branchId: id,
    monthlyFee: amount,
  }),
], unknownAction);

export type AccountDto = {
  id: number;
  /** Чи є що показувати за адресою /api/avatar/{id}. */
  hasAvatar: boolean;
  /** ПІБ; порожній рядок, поки його не заповнили. */
  name: string;
  email: string;
  role: UserRole;
  /** Назва філії керуючого; у власника порожня — він не прив’язаний до однієї. */
  branchName: string;
};

export const registerRequest = z.object({
  token: z.string().min(1, "Немає токена запрошення"),
  name: z.string().trim().min(1, "ПІБ обов’язкове").max(120),
  password: z.string().min(8, "Пароль має бути щонайменше 8 символів").max(200),
});

// ------------------------------------------------------------------ passwords

export const forgotRequest = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("Некоректна пошта")),
});

export const resetRequest = z.object({
  token: z.string().min(1, "Немає токена"),
  password: z.string().min(8, "Пароль має бути щонайменше 8 символів").max(200),
});

export type InviteDto = {
  id: number;
  email: string;
  role: UserRole;
  branchName: string;
  expiresAt: string;
  /** "waiting" — чинне, "expired" — вийшов термін, "accepted" — уже використане. */
  status: "waiting" | "expired" | "accepted";
};

// ----------------------------------------------------------------- admin

export const adminRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("kindergarten_create"),
    name: z.string().trim().min(1, "Назва садочка обов’язкова").max(120),
  }),
  z.object({
    kind: z.literal("kindergarten_rename"),
    kindergartenId: id,
    name: z.string().trim().min(1, "Назва садочка обов’язкова").max(120),
  }),
  z.object({
    kind: z.literal("owner_invite"),
    kindergartenId: id,
    email: z.string().trim().toLowerCase().pipe(z.email("Некоректна пошта")),
    days: z.coerce.number().int().min(1).max(30).default(7),
  }),
  z.object({ kind: z.literal("admin_invite_revoke"), inviteId: id }),
  z.object({ kind: z.literal("kindergarten_delete"), kindergartenId: id }),
  z.object({
    kind: z.literal("branch_create"),
    kindergartenId: id,
    name: z.string().trim().min(1, "Назва філії обов’язкова").max(120),
    address: z.string().trim().max(200).default(""),
    monthlyFee: amount.default(0),
  }),
  z.object({ kind: z.literal("branch_delete"), branchId: id }),
  /** Надіслати користувачу посилання для нового пароля. */
  z.object({ kind: z.literal("password_reset"), userId: id }),
  /** Режим перегляду для користувача: true — лише дивиться. */
  z.object({
    kind: z.literal("read_only"),
    userId: id,
    readOnly: z.boolean(),
  }),
], unknownAction);

export type AdminPersonDto = {
  id: number;
  hasAvatar: boolean;
  name: string;
  email: string;
  role: UserRole;
  /** Філія керуючого; у власника порожня. */
  branchName: string;
  /** Режим перегляду: людина лише дивиться. */
  readOnly: boolean;
};

export type AdminBranchDto = {
  id: number;
  name: string;
  address: string;
  groups: number;
  /** Діти, які не вибули — те саме число, що й на решті екранів. */
  children: number;
  /** Усі записи дітей, разом із вибулими: саме стільки зникне при видаленні. */
  childrenTotal: number;
  staff: number;
};

export type AdminKindergartenDto = {
  id: number;
  name: string;
  createdAt: string;
  branches: AdminBranchDto[];
  owners: AdminPersonDto[];
  managers: AdminPersonDto[];
  totals: {
    branches: number;
    groups: number;
    /** Усі записи дітей — число для попередження перед видаленням. */
    children: number;
    staff: number;
    people: number;
  };
  /** Запрошення власників саме цього садочка. */
  invites: InviteDto[];
};

export type AdminSnapshot = {
  kindergartens: AdminKindergartenDto[];
  totals: {
    kindergartens: number;
    branches: number;
    groups: number;
    children: number;
  };
  /** Посилання щойно створеного запрошення — повертається один раз. */
  newInviteUrl?: string;
  /** Щойно запущене скидання пароля. `link` є лише тоді, коли лист не пішов
   *  (пошта не налаштована): тоді посилання передає сам супер-адміністратор. */
  passwordReset?: {
    userId: number;
    email: string;
    delivered: "sent" | "logged";
    link?: string;
  };
  error?: string;
};

export type JobTitleDto = {
  id: number;
  name: string;
  /** Посаду спустив власник — керуючий її не прибирає. */
  addedByOwner: boolean;
  /** Заготовки для нового працівника з цією посадою. */
  salaryType: SalaryType;
  /** Основна сума — місячна, денна, за заняття або ставка в «ставка + за
   *  заняття»; яка саме, каже `salaryType`. */
  rate: number;
  /** Друга сума, потрібна лише для «ставка + за заняття». */
  lessonRate: number;
  vacationQuota: number;
  dayOffQuota: number;
};

export type BranchSettingsDto = {
  id: number;
  name: string;
  address: string;
  /** null — філія користується типовою схемою. */
  theme: ColorTheme | null;
  /** Схему поставив власник; керуючий її вже не змінює. */
  lockedByOwner: boolean;
  /** Чи може той, хто дивиться, змінити схему саме цієї філії. */
  canEditTheme: boolean;
  /** Чи може він міняти назву й адресу — це робота власника. */
  canEditDetails: boolean;
  /** Базова місячна плата філії. */
  monthlyFee: number;
  /** Плату міняє власник і керуючий цієї філії; вихователь — ні. */
  canEditFee: boolean;
  /** Посади, доступні у випадайці працівників цієї філії. */
  jobTitles: JobTitleDto[];
};

export type SettingsSnapshot = {
  me: AccountDto;
  /** Садочок, у якому працює той, хто дивиться. */
  kindergartenName: string;
  /** Решта акаунтів — лише для власника. Керуючий бачить тільки себе, тож у
   *  нього цей список завжди порожній. */
  others: AccountDto[];
  /** Особиста схема власника; у керуючого завжди null — він міняє схему філії. */
  personalTheme: ColorTheme | null;
  /** Схема, у якій зараз намальований інтерфейс. */
  activeTheme: ColorTheme;
  /** Філії, доступні для налаштування: власнику — усі, керуючому — його одна. */
  branches: BranchSettingsDto[];
  /** Бібліотека посад садочка — зразок, який власник розкладає по філіях.
   *  Керуючий її не бачить: вона не його. */
  jobTitles: JobTitleDto[];
  /** Запрошення — лише для власника; у керуючого список завжди порожній. */
  invites: InviteDto[];
  /** Посилання щойно створеного запрошення. Повертається рівно один раз:
   *  у базі лежить тільки хеш, тож відновити його потім нізвідки. */
  newInviteUrl?: string;
  /** Чи пішов лист про зміну пароля. `logged` — SMTP не налаштований, і
   *  посилання лишилось у лозі сервера. */
  passwordMail?: "sent" | "logged";
  error?: string;
};

/** Що показати на сторінці реєстрації до того, як людина щось увела. */
export type InviteCheckDto = {
  email: string;
  role: UserRole;
  branchName: string;
  error?: string;
};

export type ReportMonthDto = {
  /** "YYYY-MM" */
  month: string;
  income: number;
  salaryPaid: number;
  otherExpenses: number;
  expenses: number;
  balance: number;
};

export type ReportsSnapshot = {
  /** Which scope the totals below cover. */
  period: "year" | "month";
  year: number;
  /** "YYYY-MM" when period is "month". */
  month: string | null;
  /** Always the twelve months of `year`, so a monthly report still shows
   *  where the selected month sits in the year. */
  months: ReportMonthDto[];
  totals: {
    income: number;
    salaryPaid: number;
    otherExpenses: number;
    expenses: number;
    balance: number;
    bestMonth: string | null;
    /** Невиплачена зарплата станом на кінець періоду: враховані лише виплати,
     *  зроблені до цієї дати, тож пізніша виплата минулий звіт не змінює. */
    salaryDebtAtEnd: number;
    debtAsOf: string;
  };
  /** Expense structure for the year, salary included. */
  categories: CategoryTotal[];
  /** Наповнюваність груп за той самий період, що й решта звіту. */
  groups: { name: string; children: number }[];
  /** Діти за період звіту, а не станом на сьогодні: `inPeriod` — скільки їх
   *  було в садочку хоч один день періоду, `joined` / `left` — скільки за цей
   *  час прийшло й вибуло, `paused` — скільки на паузі зараз. */
  children: {
    inPeriod: number;
    joined: number;
    left: number;
    paused: number;
    /** Велика цифра: дітей у садочку на дату `headcountDate` — зараз
     *  (`today`), на закриття місяця (`closed`) або на кінець періоду. */
    headcount: number;
    headcountAsOf: "today" | "closed" | "periodEnd";
    headcountDate: string;
  };
  /** Salary handed over during the period, per person. `accrued` and
   *  `remaining` are filled in only for a monthly report — computing them for
   *  a whole year would mean recomputing every timesheet. */
  staff: {
    id: number;
    name: string;
    role: string;
    paid: number;
    accrued: number | null;
    remaining: number | null;
  }[];
  waitlist: Record<WaitlistStatus, number> & { total: number };
  error?: string;
};

export type BranchDto = {
  id: number;
  name: string;
  address: string;
  monthlyFee: number;
  children: number;
  staff: number;
  managers: { id: number; name: string; email: string }[];
};

export type BranchesSnapshot = {
  branches: BranchDto[];
  /** Accounts that could be made managers, plus those already assigned. */
  users: { id: number; name: string; email: string; branchId: number | null }[];
  error?: string;
};

/** What the current viewer is allowed to see; drives the branch picker. */
export type ScopeDto = {
  branchId: number;
  branchName: string;
  isOwner: boolean;
  /** Власник або керуючий — див. `Scope.canManageBranch`. */
  canManageBranch: boolean;
  /** Режим перегляду: сторінки показують це, а сервер відхиляє зміни. */
  readOnly: boolean;
  canSwitch: boolean;
  branches: { id: number; name: string }[];
  error?: string;
};

/** Turns a ZodError into the single-string shape the UI already renders. */
export function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue?.message ?? "Некоректні дані";
}
