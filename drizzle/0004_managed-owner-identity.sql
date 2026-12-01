ALTER TABLE "user" ADD COLUMN "native_uid" text;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_native_uid_unique" UNIQUE("native_uid");
--> statement-breakpoint
UPDATE "response_deliveries" SET "status" = 'uncertain',
  "detail" = 'Previous mail acceptance is unconfirmed. Check the inbox. Fold won’t repeat this alert.'
  WHERE "kind" = 'alert' AND "status" IN ('pending', 'failed');
--> statement-breakpoint
UPDATE "response_settings" SET "alert" = "alert" - 'challenge' WHERE "alert" ? 'challenge';
