import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { Answers, FormSchema } from "../lib/form-schema";
import type { AlertSettings, DeliveryKind, DeliveryStatus, SheetsSettings } from "../lib/response-delivery";
import { user } from "./auth-schema";
import type { MailJobState } from "./mail-jobs";

export * from "./auth-schema";

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: text("owner_id").notNull().unique().references(() => user.id, { onDelete: "cascade" }),
  // Left empty until the owner names the company: the app then shows its own wording.
  name: text("name"),
  logo: text("logo"),
  timeZone: text("time_zone"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const forms = pgTable("forms", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  draft: jsonb("draft").$type<FormSchema>().notNull(),
  // What the owner typed while a question is still incomplete. "draft" keeps the last complete version.
  unfinished: jsonb("unfinished").$type<FormSchema>(),
  published: jsonb("published").$type<FormSchema>(),
  isPublished: boolean("is_published").default(false).notNull(),
  archived: boolean("archived").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("forms_workspace_idx").on(table.workspaceId),
  check("published_schema_required", sql`not ${table.isPublished} or ${table.published} is not null`),
]);

// The logos chosen as files. A form's draft and published version each name theirs by its hash, so a new one stays private until it is published.
export const formLogos = pgTable("form_logos", {
  formId: uuid("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  hash: text("hash").notNull(),
  picture: text("picture").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [primaryKey({ columns: [table.formId, table.hash] })]);

export const responses = pgTable("responses", {
  id: uuid("id").defaultRandom().primaryKey(),
  formId: uuid("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  schemaSnapshot: jsonb("schema_snapshot").$type<FormSchema>().notNull(),
  answers: jsonb("answers").$type<Answers>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("responses_form_idx").on(table.formId)]);


export const mailJobs = pgTable("mail_jobs", {
  key: text("key").primaryKey(),
  recipient: text("recipient").notNull(),
  scope: text("scope"),
  responseId: uuid("response_id").references(() => responses.id, { onDelete: "cascade" }),
  payload: text("payload"),
  state: text("state").$type<MailJobState>().notNull().default("pending"),
  receipt: jsonb("receipt").$type<import("./managed-email").MailReceipt>(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("mail_jobs_scope_created_idx").on(table.scope, table.createdAt)]);

export const recoveryClaims = pgTable("recovery_claims", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  token: uuid("token").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const responseSettings = pgTable("response_settings", {
  formId: uuid("form_id").primaryKey().references(() => forms.id, { onDelete: "cascade" }),
  alert: jsonb("alert").$type<AlertSettings>().notNull().default({}),
  sheets: jsonb("sheets").$type<SheetsSettings>().notNull().default({}),
});

export const responseDeliveries = pgTable("response_deliveries", {
  responseId: uuid("response_id").notNull().references(() => responses.id, { onDelete: "cascade" }),
  formId: uuid("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  kind: text("kind").$type<DeliveryKind>().notNull(),
  status: text("status").$type<DeliveryStatus>().notNull().default("pending"),
  detail: text("detail"),
  alertPayload: jsonb("alert_payload"),
  mailKey: text("mail_key"),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  alertClaimToken: uuid("alert_claim_token"),
  alertClaimExpiresAt: timestamp("alert_claim_expires_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.responseId, table.kind] }),
  index("response_deliveries_form_status_idx").on(table.formId, table.kind, table.status),
]);
