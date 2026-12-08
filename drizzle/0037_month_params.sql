CREATE TABLE "month_params" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer NOT NULL,
	"month" date NOT NULL,
	"data" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "month_params" ADD CONSTRAINT "month_params_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_month_params_branch_month" ON "month_params" USING btree ("branch_id","month");--> statement-breakpoint
-- Місяці, закриті до появи параметрів, отримують їх зі своїх знімків — тими
-- самими правилами, що й paramsFromSnapshot у lib/month-params.ts. Так
-- застосунок читає маленький рядок параметрів, а не весь знімок.
INSERT INTO "month_params" ("branch_id", "month", "data")
SELECT
	mc."branch_id",
	mc."month",
	jsonb_build_object(
		'workdays', CASE WHEN jsonb_typeof(d->'staff'->'workdays') = 'number' THEN d->'staff'->'workdays' ELSE '0'::jsonb END,
		'staff', COALESCE((
			SELECT jsonb_object_agg(r->>'id', jsonb_build_object(
				'salaryType', COALESCE(r->'salaryType', '"monthly"'::jsonb),
				'monthlyRate', CASE WHEN jsonb_typeof(r->'monthlyRate') = 'number' THEN r->'monthlyRate' ELSE '0'::jsonb END,
				'dailyRate', CASE WHEN jsonb_typeof(r->'dailyRate') = 'number' THEN r->'dailyRate' ELSE '0'::jsonb END,
				'lessonRate', CASE WHEN jsonb_typeof(r->'lessonRate') = 'number' THEN r->'lessonRate' ELSE '0'::jsonb END,
				'vacationQuota', CASE WHEN jsonb_typeof(r->'vacationQuota') = 'number' THEN r->'vacationQuota' ELSE '0'::jsonb END,
				'dayOffQuota', CASE WHEN jsonb_typeof(r->'dayOffQuota') = 'number' THEN r->'dayOffQuota' ELSE '0'::jsonb END,
				'active', CASE WHEN r ? 'active' THEN to_jsonb(COALESCE(r->>'active', 'false') NOT IN ('false', '0', '', 'null')) ELSE 'true'::jsonb END
			))
			FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d->'staff'->'rows') = 'array' THEN d->'staff'->'rows' ELSE '[]'::jsonb END) r
			WHERE jsonb_typeof(r->'id') = 'number'
		), '{}'::jsonb),
		'children', COALESCE((
			SELECT jsonb_object_agg(r->>'id', jsonb_build_object(
				'feeMode', CASE WHEN r->>'feeMode' = 'daily' THEN 'daily' ELSE 'monthly' END,
				'fee', CASE WHEN jsonb_typeof(r->'fee') = 'number' THEN r->'fee' ELSE '0'::jsonb END,
				'dailyRate', CASE WHEN jsonb_typeof(r->'dailyRate') = 'number' THEN r->'dailyRate' ELSE '0'::jsonb END,
				'left', to_jsonb(COALESCE(r->>'left', 'false') NOT IN ('false', '0', '', 'null'))
			))
			FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d->'payments'->'rows') = 'array' THEN d->'payments'->'rows' ELSE '[]'::jsonb END) r
			WHERE jsonb_typeof(r->'id') = 'number'
		), '{}'::jsonb)
	)::text AS "data"
FROM "month_closes" mc, LATERAL (SELECT mc."data"::jsonb AS d) snap

ON CONFLICT ("branch_id", "month") DO NOTHING;
