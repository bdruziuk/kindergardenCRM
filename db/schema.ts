import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Money is always numeric(12,2) read back as a JS number; dates are `date`
// columns read back as "YYYY-MM-DD" strings, which is what the API emits.
const money = (name: string) =>
  numeric(name, { precision: 12, scale: 2, mode: "number" });
const day = (name: string) => date(name, { mode: "string" });

export const childStatus = pgEnum("child_status", ["active", "paused", "left"]);
/**
 * Як нараховується плата дитині.
 *
 * `monthly` — та сама сума щомісяця: плата філії або індивідуальна.
 * `daily` — стільки, скільки дитина відходила: ставка за день на кількість
 * днів, яку заводять за місяць. Такій дитині місячна плата не нараховується
 * взагалі, тож у «Заплановано» вона потрапляє лише після того, як дні внесли.
 */
export const feeMode = pgEnum("fee_mode", ["monthly", "daily"]);
export const paymentMethod = pgEnum("payment_method", ["cash", "iban", "card"]);
export const salaryType = pgEnum("salary_type", [
  "monthly",
  "daily",
  "lesson",
  /** Ставка плюс оплата за кожне проведене заняття. Ставка тут не ділиться
   *  на робочі дні, як у місячній: вона додається до занять як є. */
  "base_lesson",
]);
export const salaryKind = pgEnum("salary_kind", ["advance", "salary"]);
export const attendanceKind = pgEnum("attendance_kind", [
  "worked",
  "absent",
  "vacation",
  "day_off",
]);
export const waitlistStatus = pgEnum("waitlist_status", [
  "waiting",
  "invited",
  "enrolled",
  "declined",
]);
export const userRole = pgEnum("user_role", [
  // `superadmin` стоїть над садочками й не належить жодному: він веде реєстр
  // і роздає запрошення власникам, але в операційні розділи не заходить.
  "superadmin",
  "admin",
  "manager",
  "teacher",
]);
export const colorTheme = pgEnum("color_theme", [
  "green",
  "blue",
  "red",
  "yellow",
]);

/**
 * Садочок — орендар. Усе операційне (філії, групи, діти, персонал, гроші)
 * належить рівно одному садочку, і саме тут проходить межа ізоляції: власник
 * одного садочка не має бачити дітей іншого.
 */
export const kindergartens = pgTable(
  "kindergartens",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("idx_kindergartens_name").on(t.name)],
);

export const branches = pgTable(
  "branches",
  {
    id: serial("id").primaryKey(),
    kindergartenId: integer("kindergarten_id")
      .notNull()
      .references(() => kindergartens.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    address: text("address"),
    monthlyFee: money("monthly_fee").notNull().default(0),
    /** Схема інтерфейсу для тих, хто працює в цій філії; null — типова. */
    theme: colorTheme("theme"),
    /** Схему поставив власник, тож керуючий її вже не змінює. Прапорець
     *  потрібен саме тому, що за самим `theme` не видно, хто його виставив. */
    themeByOwner: boolean("theme_by_owner").notNull().default(false),
  },
  (t) => [uniqueIndex("idx_branches_name").on(t.kindergartenId, t.name)],
);

export const groups = pgTable(
  "groups",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    ageRange: text("age_range").notNull().default(""),
    icon: text("icon").notNull().default("✦"),
    color: text("color").notNull().default("star"),
  },
  (t) => [uniqueIndex("idx_groups_branch_name").on(t.branchId, t.name)],
);

/**
 * Хто закріплений за групою.
 *
 * Посада тут не дублюється: вона вже є в `staff.role`, заведена при додаванні
 * працівника, і зберігати її вдруге означало б тримати два джерела правди —
 * зміна посади в картці мовчки розійшлася б із тим, що видно в групі.
 *
 * Зв'язок «багато до багатьох» навмисно: у групі буває і вихователь, і кілька
 * помічників, а той самий помічник може ходити на дві групи.
 */
export const groupStaff = pgTable(
  "group_staff",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("idx_group_staff").on(t.groupId, t.staffId)],
);

/**
 * Посади працівників.
 *
 * Один рядок — або **зразок** у бібліотеці садочка (`branchId` порожній), або
 * посада, доступна в конкретній філії. Дві ролі в одній таблиці, бо різниця
 * між ними лише в тому, чи прив'язані вони до філії, а поля однакові.
 *
 * `addedByOwner` розрізняє, хто додав посаду в філію: керуючий може прибирати
 * свої, але не ті, що спустив власник.
 *
 * У `staff.role` лишається текст, а не посилання сюди: інакше видалення
 * посади ламало б картки вже заведених працівників. Ця таблиця наповнює
 * випадайку, а не володіє тим, що вже обрано.
 */
export const jobTitles = pgTable(
  "job_titles",
  {
    id: serial("id").primaryKey(),
    kindergartenId: integer("kindergarten_id")
      .notNull()
      .references(() => kindergartens.id, { onDelete: "cascade" }),
    /** null — зразок у бібліотеці власника; інакше посада саме цієї філії. */
    branchId: integer("branch_id").references(() => branches.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    addedByOwner: boolean("added_by_owner").notNull().default(true),
    /** Заготовки для нового працівника з цією посадою. Одна ставка, а не три:
     *  тип оплати визначає, яке саме поле показує форма, тож зберігати решту
     *  означало б тримати числа, яких ніхто не побачить. */
    salaryType: salaryType("salary_type").notNull().default("monthly"),
    /** Основна сума: місячна, денна, за заняття — або ставка в «ставка +
     *  за заняття». Яку саме, каже `salaryType`. */
    rate: money("rate").notNull().default(0),
    /** Друга сума, потрібна лише для «ставка + за заняття». */
    lessonRate: money("lesson_rate").notNull().default(0),
    vacationQuota: integer("vacation_quota").notNull().default(0),
    dayOffQuota: integer("day_off_quota").notNull().default(0),
  },
  (t) => [
    // Два часткові індекси, а не один спільний: у Postgres NULL не дорівнює
    // NULL, тож звичайний унікальний індекс пропустив би дублікати в
    // бібліотеці, де branch_id порожній.
    uniqueIndex("idx_job_titles_library")
      .on(t.kindergartenId, t.name)
      .where(sql`${t.branchId} is null`),
    uniqueIndex("idx_job_titles_branch")
      .on(t.branchId, t.name)
      .where(sql`${t.branchId} is not null`),
  ],
);

export const children = pgTable(
  "children",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    groupId: integer("group_id").references(() => groups.id, {
      onDelete: "set null",
    }),
    fullName: text("full_name").notNull(),
    birthDate: day("birth_date"),
    // null means "use the branch monthly fee"
    customFee: money("custom_fee"),
    /** Місячна плата чи поденна — див. `feeMode`. */
    feeMode: feeMode("fee_mode").notNull().default("monthly"),
    /** Ставка за один день. Має сенс лише при `feeMode = 'daily'`; за місячної
     *  оплати лишається нулем і ні на що не впливає. Своя в кожної дитини:
     *  поденні умови тут — виняток, узгоджений із конкретною сім'єю, а не
     *  тариф філії. */
    dailyRate: money("daily_rate").notNull().default(0),
    status: childStatus("status").notNull().default("active"),
    /** Enrolment window. A report for a period counts a child when the two
     *  overlap, so a child who left in May no longer inflates September and a
     *  child who arrived in September does not appear in the spring.
     *  Both are nullable: null means "as far back / as far ahead as we know". */
    enrolledAt: day("enrolled_at"),
    leftAt: day("left_at"),
  },
  (t) => [index("idx_children_branch_group").on(t.branchId, t.groupId)],
);

export const relatives = pgTable(
  "relatives",
  {
    id: serial("id").primaryKey(),
    childId: integer("child_id")
      .notNull()
      .references(() => children.id, { onDelete: "cascade" }),
    fullName: text("full_name").notNull(),
    relation: text("relation").notNull().default("Родич"),
    phone: text("phone"),
    email: text("email"),
  },
  (t) => [index("idx_relatives_child").on(t.childId)],
);

/**
 * Заплановане свято дня народження: коли, о котрій і скільки триває.
 *
 * Одне свято — одна дитина. Якщо в один день іменинників кілька, свят теж
 * кілька: у кожного свій час і своя тривалість, і їх можна рухати окремо.
 * Дата не мусить збігатися з днем народження — свято часто переносять на
 * найближчий робочий день.
 */
export const birthdayParties = pgTable(
  "birthday_parties",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    childId: integer("child_id")
      .notNull()
      .references(() => children.id, { onDelete: "cascade" }),
    date: day("date").notNull(),
    /** Початок, «ГГ:ХХ». Текстом: часового поясу в свята немає. */
    startTime: text("start_time").notNull(),
    /** Тривалість у хвилинах. */
    durationMinutes: integer("duration_minutes").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("idx_birthday_parties_branch_date").on(t.branchId, t.date)],
);

/**
 * Скільки днів дитина відходила за місяць — основа нарахування при поденній
 * оплаті.
 *
 * Одне число на місяць, а не рядок на кожен день: у садочку відвідування
 * зводять наприкінці місяця й називають підсумок, тож зберігати ще й
 * поденний табель означало б вести облік, якого ніхто не веде. Якщо колись
 * знадобиться саме табель, ця таблиця стане його підсумком, а не завадою.
 *
 * Рядка може не бути зовсім — це і означає «дні ще не внесли»: тоді дитині
 * нічого не нараховано, і вона не роздуває «Заплановано» нулем чи здогадкою.
 */
export const childMonthDays = pgTable(
  "child_month_days",
  {
    id: serial("id").primaryKey(),
    childId: integer("child_id")
      .notNull()
      .references(() => children.id, { onDelete: "cascade" }),
    /** Перший день місяця — так само, як `payments.billingMonth`. */
    month: day("month").notNull(),
    days: integer("days").notNull(),
  },
  (t) => [uniqueIndex("idx_child_month_days").on(t.childId, t.month)],
);

export const paymentPurpose = pgEnum("payment_purpose", ["tuition", "entrance"]);

export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    childId: integer("child_id")
      .notNull()
      .references(() => children.id, { onDelete: "cascade" }),
    // first day of the billing month
    billingMonth: day("billing_month").notNull(),
    purpose: paymentPurpose("purpose").notNull().default("tuition"),
    amount: money("amount").notNull(),
    method: paymentMethod("method").notNull(),
    paidAt: day("paid_at").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("idx_payments_month_child").on(t.billingMonth, t.childId)],
);

/**
 * Квитанція, прикріплена до оплати.
 *
 * Окрема таблиця, а не колонка в `payments`: сторінка оплат щоразу вантажить
 * усі оплати місяця, і base64-файл у тому ж рядку тягнув би за собою мегабайти
 * на кожне відкриття. Тут вони лежать осторонь і читаються лише тоді, коли
 * квитанцію справді відкривають.
 *
 * Одна на оплату — `unique` на `payment_id`: повторне прикріплення замінює
 * попередню, а не накопичує невідомо що.
 */
export const paymentReceipts = pgTable(
  "payment_receipts",
  {
    id: serial("id").primaryKey(),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    /** Вміст у base64 — сховища файлів тут немає, а диск контейнера ефемерний. */
    data: text("data").notNull(),
    /** Розмір у байтах: показати «2,1 МБ», не розпаковуючи вміст. */
    size: integer("size").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("idx_payment_receipts_payment").on(t.paymentId)],
);

export const staff = pgTable(
  "staff",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    fullName: text("full_name").notNull(),
    role: text("role").notNull(),
    /** Телефон; порожній — не всі його лишають, і вимагати його немає підстав. */
    phone: text("phone"),
    birthDate: day("birth_date"),
    salaryType: salaryType("salary_type").notNull().default("monthly"),
    monthlyRate: money("monthly_rate").notNull().default(0),
    dailyRate: money("daily_rate").notNull().default(0),
    lessonRate: money("lesson_rate").notNull().default(0),
    // Paid vacation is an annual entitlement; paid days off are a monthly one.
    vacationQuota: integer("vacation_quota").notNull().default(0),
    dayOffQuota: integer("day_off_quota").notNull().default(0),
    active: boolean("active").notNull().default(true),
    /** Фото працівника в base64 (без префікса `data:`) і його тип — так само,
     *  як аватарка користувача: квадрат 256 px, обрізаний ще в браузері.
     *  Віддається маршрутом /api/staff-photo/{id}, а не в списках. */
    photo: text("photo"),
    photoMime: text("photo_mime"),
  },
  (t) => [index("idx_staff_branch").on(t.branchId)],
);

export const staffAttendance = pgTable(
  "staff_attendance",
  {
    id: serial("id").primaryKey(),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    workDate: day("work_date").notNull(),
    kind: attendanceKind("kind").notNull(),
  },
  (t) => [uniqueIndex("idx_attendance_staff_date").on(t.staffId, t.workDate)],
);

/** One row per lesson taught. A day with three lessons has three rows, so the
 *  optional note belongs to the lesson rather than to the day. */
export const lessons = pgTable(
  "lessons",
  {
    id: serial("id").primaryKey(),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    workDate: day("work_date").notNull(),
    note: text("note"),
  },
  (t) => [index("idx_lessons_staff_date").on(t.staffId, t.workDate)],
);

/**
 * Вирахування із зарплати за місяць роботи — сума, яку віднімають від
 * нарахованого (штраф, утримання, повернення авансу поза системою тощо).
 *
 * Одне число на працівника й місяць, як `child_month_days`: його вводять
 * підсумком, а не набирають з окремих операцій. Немає рядка — вирахувань
 * немає. Нараховане після вирахування не стає від'ємним.
 */
export const staffDeductions = pgTable(
  "staff_deductions",
  {
    id: serial("id").primaryKey(),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    /** Перший день місяця роботи — так само, як `salary_payments.month`. */
    month: day("month").notNull(),
    amount: money("amount").notNull(),
    note: text("note"),
  },
  (t) => [uniqueIndex("idx_staff_deductions").on(t.staffId, t.month)],
);

/** Money actually handed to a staff member, as opposed to what the timesheet
 *  accrues. `month` is the payroll month being settled; `paidAt` is when the
 *  cash actually left, so an August salary paid in September counts towards
 *  August payroll but September expenses. */
export const salaryPayments = pgTable(
  "salary_payments",
  {
    id: serial("id").primaryKey(),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    month: day("month").notNull(),
    kind: salaryKind("kind").notNull(),
    amount: money("amount").notNull(),
    /** Зарплата — теж витрата, і теж має вид: без нього підсумок за видами
     *  не сходився б саме на найбільшій статті. */
    method: paymentMethod("method").notNull().default("cash"),
    paidAt: day("paid_at").notNull(),
    note: text("note"),
  },
  (t) => [
    index("idx_salary_payments_staff_month").on(t.staffId, t.month),
    index("idx_salary_payments_paid_at").on(t.paidAt),
  ],
);

/** Hand-entered expenses and other income; parent payments stay in payments. */
export const transactionDirection = pgEnum("transaction_direction", ["expense", "income"]);

export const transactions = pgTable(
  "transactions",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    direction: transactionDirection("direction").notNull().default("expense"),
    category: text("category").notNull(),
    amount: money("amount").notNull(),
    /** Чим заплатили. Потрібно, щоб витрата віднімалася саме від доходів того
     *  самого виду: готівка з готівки, карта з карти. */
    method: paymentMethod("method").notNull().default("cash"),
    occurredAt: day("occurred_at").notNull(),
    note: text("note"),
  },
  (t) => [index("idx_transactions_branch_date").on(t.branchId, t.occurredAt)],
);

/** Children queued for a place: the child, one contact parent, and what the
 *  family is hoping for — a particular group, a starting month, or both. */
export const waitlist = pgTable(
  "waitlist",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    enrolledChildId: integer("enrolled_child_id").references(() => children.id, { onDelete: "restrict" }),
    childName: text("child_name").notNull(),
    childBirthDate: day("child_birth_date"),
    parentName: text("parent_name").notNull(),
    parentPhone: text("parent_phone").notNull(),
    parentEmail: text("parent_email"),
    /** Wished-for group; null means no preference. */
    preferredGroupId: integer("preferred_group_id").references(() => groups.id, {
      onDelete: "set null",
    }),
    /** First day of the month the family wants to start from. */
    desiredFrom: day("desired_from"),
    status: waitlistStatus("status").notNull().default("waiting"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("idx_waitlist_branch_status").on(t.branchId, t.status)],
);

/** Вікові категорії черги. В одну групу садочок бере дітей кількох років
 *  народження, тож категорія задається діапазоном років, а не роком: «Молодша»
 *  може означати 2022–2023. Діапазони не мусять бути суцільними — дитина, чий
 *  рік не потрапив у жодну категорію, показується окремим блоком. */
/**
 * Запрошення на створення облікового запису.
 *
 * Реєстрації в застосунку немає й не буде: у базі імена дітей і телефони
 * батьків. Натомість власник видає одноразове посилання, у якому вже зашиті
 * роль і філія, а запрошений лише задає собі ПІБ та пароль — тож пароль не
 * проходить через власника й не мандрує месенджерами.
 *
 * Зберігаємо не сам токен, а його SHA-256: витік бази не дає робочих посилань.
 */
export const invites = pgTable(
  "invites",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    email: text("email").notNull(),
    role: userRole("role").notNull().default("manager"),
    /** Садочок, у який запрошують. null лише в запрошеннях від супер-
     *  адміністратора до створення садочка — таких зараз немає. */
    kindergartenId: integer("kindergarten_id").references(
      () => kindergartens.id,
      { onDelete: "cascade" },
    ),
    /** Філія майбутнього керуючого; у власника null. */
    branchId: integer("branch_id").references(() => branches.id, {
      onDelete: "set null",
    }),
    invitedBy: integer("invited_by").references(() => users.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Проставляється при використанні — посилання одноразове. */
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("idx_invites_token").on(t.tokenHash),
    index("idx_invites_email").on(t.email),
  ],
);

/**
 * Одноразові посилання на встановлення пароля — і для «забули пароль», і для
 * зміни з налаштувань: обидва шляхи ведуть на пошту, тож механізм один.
 *
 * Як і в запрошеннях, зберігається лише SHA-256 токена. Живуть вони куди
 * менше: запрошення чекає тижнями, а лист про пароль відкривають одразу, і
 * довгий термін тут — лише зайве вікно для того, хто дістався скриньки.
 */
export const passwordResets = pgTable(
  "password_resets",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Проставляється при використанні — посилання одноразове. */
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("idx_password_resets_token").on(t.tokenHash),
    index("idx_password_resets_user").on(t.userId),
  ],
);

export const ageCategories = pgTable(
  "age_categories",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    /** Обидва роки включно. */
    fromYear: integer("from_year").notNull(),
    toYear: integer("to_year").notNull(),
  },
  (t) => [uniqueIndex("idx_age_categories_branch_name").on(t.branchId, t.name)],
);

/**
 * Закритий місяць філії.
 *
 * Сторінки місяця рахуються з довідників, які живуть далі: плата за садок,
 * ставки, склад дітей і персоналу. Відкривши минулий місяць, ми побачили б
 * його перерахованим за сьогоднішніми значеннями — тобто неправду. Тому
 * закритий місяць віддається зі знімка, знятого на момент закриття, і більше
 * не редагується.
 *
 * Знімок — JSON усіх трьох сторінок місяця. Зберігати обчислене, а не сировину,
 * тут доречно саме тому, що мета — показати рівно те, що бачили тоді.
 */
export const monthCloses = pgTable(
  "month_closes",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    /** Перший день закритого місяця. */
    month: day("month").notNull(),
    data: text("data").notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedBy: integer("closed_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (t) => [uniqueIndex("idx_month_closes_branch_month").on(t.branchId, t.month)],
);

/**
 * Ставки й плати місяця, заморожені першим закриттям.
 *
 * Окремо від `month_closes` навмисно: відкриття місяця видаляє закриття, а
 * параметри мають пережити його. Інакше відкритий, щоб дописати день у табель,
 * місяць перерахувався б сьогоднішніми ставками й «з'їхав».
 *
 * `data` — JSON `MonthParams` (див. `lib/month-params.ts`).
 */
export const monthParams = pgTable(
  "month_params",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    /** Перший день місяця. */
    month: day("month").notNull(),
    data: text("data").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("idx_month_params_branch_month").on(t.branchId, t.month)],
);

/**
 * Скільки грошей було в касі на задану дату — те, що неможливо вивести з
 * операцій: до першого запису в системі каса вже була не порожня.
 *
 * Домовленість про дату одна й без винятків: запис описує стан на ранок
 * `asOf`, тобто операції самого цього дня в нього ще не входять і додаються
 * далі звичайним рухом. Інакше оплата, внесена того самого дня, потрапила б у
 * підсумок двічі.
 *
 * Рядки не перезаписуються, а додаються: виправлення — це новий запис із
 * новішою датою, тож видно, хто і коли поправив. Початковий залишок доходом
 * не є й у «Доходи за період» не потрапляє.
 */
export const cashOpeningBalances = pgTable(
  "cash_opening_balances",
  {
    id: serial("id").primaryKey(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
    method: paymentMethod("method").notNull(),
    amount: money("amount").notNull().default(0),
    /** Стан на ранок цього дня. */
    asOf: day("as_of").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: integer("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    uniqueIndex("idx_cash_opening_branch_method_date").on(
      t.branchId,
      t.method,
      t.asOf,
    ),
  ],
);

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    name: text("name"),
    /** `admin` is the owner: sees every branch and creates new ones.
     *  `manager` runs exactly one, named by `branchId` below. */
    role: userRole("role").notNull().default("admin"),
    /** Садочок, у якому людина працює; null лише в супер-адміністратора. */
    kindergartenId: integer("kindergarten_id").references(
      () => kindergartens.id,
      { onDelete: "restrict" },
    ),
    /** null for the owner — they are not tied to a single branch. */
    branchId: integer("branch_id").references(() => branches.id, {
      onDelete: "set null",
    }),
    /** Особиста схема інтерфейсу власника; null — брати схему філії. */
    theme: colorTheme("theme"),
    /** Аватарка в base64 (без префікса `data:`) і її тип. Лежить у базі, бо
     *  файлова система контейнера ефемерна, а окремого сховища тут немає;
     *  зображення маленьке — сторона обрізається до 256 px ще в браузері. */
    avatar: text("avatar"),
    avatarMime: text("avatar_mime"),
    /** Режим перегляду, який ставить супер-адміністратор: людина бачить усе,
     *  що й раніше, але нічого не додає, не змінює й не видаляє. */
    readOnly: boolean("read_only").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("idx_users_email").on(t.email)],
);
