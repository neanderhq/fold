ALTER TABLE "response_deliveries" ADD COLUMN "alert_claim_token" uuid;
--> statement-breakpoint
ALTER TABLE "response_deliveries" ADD COLUMN "alert_claim_expires_at" timestamp with time zone;
