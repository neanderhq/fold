CREATE TABLE "form_logos" (
	"form_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"picture" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "form_logos_form_id_hash_pk" PRIMARY KEY("form_id","hash")
);
--> statement-breakpoint
ALTER TABLE "form_logos" ADD CONSTRAINT "form_logos_form_id_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE cascade ON UPDATE no action;