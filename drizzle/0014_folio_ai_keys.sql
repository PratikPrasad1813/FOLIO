CREATE TABLE IF NOT EXISTS "folio_ai_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"secret_enc" text NOT NULL,
	"last4" text NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folio_ai_keys_provider_chk" CHECK ("folio_ai_keys"."provider" in ('anthropic', 'openai', 'openrouter', 'google'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "folio_ai_keys" ADD CONSTRAINT "folio_ai_keys_user_id_folio_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."folio_users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "folio_ai_keys_user_provider_idx" ON "folio_ai_keys" USING btree ("user_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "folio_ai_keys_one_active_idx" ON "folio_ai_keys" USING btree ("user_id") WHERE "active";
