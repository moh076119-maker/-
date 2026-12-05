-- Migration: add staff_members and audit_logs for admin RBAC
CREATE TABLE IF NOT EXISTS "staff_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "firebase_uid" text,
  "email" text NOT NULL,
  "display_name" text NOT NULL,
  "role" text NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "invited_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "last_login_at" timestamp,
  CONSTRAINT "staff_members_firebase_uid_unique" UNIQUE("firebase_uid"),
  CONSTRAINT "staff_members_email_unique" UNIQUE("email"),
  CONSTRAINT "staff_members_invited_by_staff_members_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."staff_members"("id") ON DELETE set null ON UPDATE no action
);

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" serial PRIMARY KEY NOT NULL,
  "actor_staff_id" uuid,
  "action" text NOT NULL,
  "target_type" text NOT NULL,
  "target_id" text,
  "details" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "audit_logs_actor_staff_id_staff_members_id_fk" FOREIGN KEY ("actor_staff_id") REFERENCES "public"."staff_members"("id") ON DELETE set null ON UPDATE no action
);
