CREATE TABLE "mail_jobs" (
	"key" text PRIMARY KEY NOT NULL,
	"recipient" text NOT NULL,
	"scope" text,
	"response_id" uuid,
	"payload" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"receipt" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "response_deliveries" ADD COLUMN "mail_key" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "native_uid" text;--> statement-breakpoint
ALTER TABLE "mail_jobs" ADD CONSTRAINT "mail_jobs_response_id_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_jobs_scope_created_idx" ON "mail_jobs" USING btree ("scope","created_at");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = '"user"'::regclass AND conname = 'user_native_uid_unique') THEN
    ALTER TABLE "user" ADD CONSTRAINT "user_native_uid_unique" UNIQUE("native_uid");
  END IF;
END $$;
--> statement-breakpoint
UPDATE "response_deliveries" SET "status" = 'uncertain',
  "detail" = 'Previous mail acceptance is unconfirmed. Check the inbox. Fold won’t repeat this alert.'
  WHERE "kind" = 'alert' AND "status" IN ('pending', 'failed');
--> statement-breakpoint
UPDATE "response_settings" SET "alert" = "alert" - 'challenge' WHERE "alert" ? 'challenge';
