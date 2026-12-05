import { relations } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  fullName: text('full_name').notNull(),
  role: text('role').notNull(), // 'seeker' | 'provider' | 'admin'
  city: text('city'),
  area: text('area'),
  phone: text('phone'),
  isActive: boolean('is_active').notNull().default(true),
  authProvider: text('auth_provider').notNull().default('password'), // 'password' | 'google'
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const providers = pgTable('providers', {
  id: serial('id').primaryKey(),
  profileId: integer('profile_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  primaryProfession: text('primary_profession').notNull(),
  bio: text('bio'),
  yearsExperience: integer('years_experience').notNull().default(0),
  city: text('city').notNull(),
  area: text('area').notNull(),
  neighborhood: text('neighborhood'),
  acceptingRequests: boolean('accepting_requests').notNull().default(true),
  matchAppearancesCount: integer('match_appearances_count').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const skills = pgTable('skills', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  category: text('category'),
  aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const providerSkills = pgTable(
  'provider_skills',
  {
    id: serial('id').primaryKey(),
    providerId: integer('provider_id')
      .references(() => providers.id, { onDelete: 'cascade' })
      .notNull(),
    skillId: integer('skill_id')
      .references(() => skills.id, { onDelete: 'cascade' })
      .notNull(),
    serviceTitle: text('service_title').notNull(),
    description: text('description'),
    yearsExperience: integer('years_experience'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('provider_skills_provider_skill_idx').on(table.providerId, table.skillId)]
);

export const availability = pgTable('availability', {
  id: serial('id').primaryKey(),
  providerId: integer('provider_id')
    .references(() => providers.id, { onDelete: 'cascade' })
    .notNull(),
  scheduleType: text('schedule_type').notNull(), // 'weekly' | 'exception' | 'break' | 'day_off'
  dayOfWeek: integer('day_of_week'), // 0=Sunday .. 6=Saturday
  specificDate: text('specific_date'), // YYYY-MM-DD
  startTime: text('start_time'), // HH:MM
  endTime: text('end_time'), // HH:MM
  isAvailable: boolean('is_available').notNull().default(true),
  note: text('note'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const serviceRequests = pgTable('service_requests', {
  id: serial('id').primaryKey(),
  requestUuid: text('request_uuid').notNull().unique(),
  seekerProfileId: integer('seeker_profile_id').references(() => profiles.id, {
    onDelete: 'cascade',
  }),
  guestSessionId: text('guest_session_id'),
  guestName: text('guest_name'),
  guestContact: text('guest_contact'),
  rawDescription: text('raw_description').notNull(),
  city: text('city').notNull(),
  area: text('area'),
  requestedDate: text('requested_date').notNull(), // YYYY-MM-DD
  requestedTime: text('requested_time').notNull(), // HH:MM
  additionalDetails: text('additional_details'),
  extractedService: text('extracted_service'),
  extractedSkills: jsonb('extracted_skills').$type<string[]>().notNull().default([]),
  extractedLocation: text('extracted_location'),
  needsClarification: boolean('needs_clarification').notNull().default(false),
  clarificationQuestion: text('clarification_question'),
  status: text('status').notNull().default('new'),
  confirmedProviderId: integer('confirmed_provider_id').references(() => providers.id, {
    onDelete: 'set null',
  }),
  analysisSource: text('analysis_source'), // 'gemini' | 'n8n' | null
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export interface MatchScoreBreakdown {
  skill: number;
  experience: number;
  location: number;
  availability: number;
}

export const requestMatches = pgTable(
  'request_matches',
  {
    id: serial('id').primaryKey(),
    requestId: integer('request_id')
      .references(() => serviceRequests.id, { onDelete: 'cascade' })
      .notNull(),
    providerId: integer('provider_id')
      .references(() => providers.id, { onDelete: 'cascade' })
      .notNull(),
    matchScore: integer('match_score').notNull(),
    isAvailable: boolean('is_available').notNull(),
    unavailabilityReason: text('unavailability_reason'),
    nextAvailableDate: text('next_available_date'),
    nextAvailableTime: text('next_available_time'),
    nextAvailableEndTime: text('next_available_end_time'),
    matchReasons: jsonb('match_reasons').$type<string[]>().notNull().default([]),
    scoreBreakdown: jsonb('score_breakdown').$type<MatchScoreBreakdown>(),
    status: text('status').notNull().default('suggested'), // 'suggested' | 'selected' | 'accepted' | 'declined'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('request_matches_req_provider_idx').on(table.requestId, table.providerId)]
);

export const automationLogs = pgTable('automation_logs', {
  id: serial('id').primaryKey(),
  operationUuid: text('operation_uuid').notNull().unique(),
  requestId: integer('request_id').references(() => serviceRequests.id, { onDelete: 'set null' }),
  source: text('source').notNull(), // 'gemini' | 'n8n' | 'matching_engine'
  eventType: text('event_type').notNull(),
  status: text('status').notNull(), // 'pending' | 'success' | 'failed'
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  responseSummary: jsonb('response_summary').$type<Record<string, unknown>>(),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  profileId: integer('profile_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  type: text('type').notNull().default('info'), // 'info' | 'match' | 'warning' | 'error'
  relatedRequestId: integer('related_request_id').references(() => serviceRequests.id, {
    onDelete: 'set null',
  }),
  isRead: boolean('is_read').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const integrationSettings = pgTable('integration_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  n8nEnabled: boolean('n8n_enabled').notNull().default(false),
  n8nWebhookUrl: text('n8n_webhook_url'),
  geminiEnabled: boolean('gemini_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: serial('id').primaryKey(),
  profileId: integer('profile_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Relations
export const profilesRelations = relations(profiles, ({ one, many }) => ({
  providerProfile: one(providers, {
    fields: [profiles.id],
    references: [providers.profileId],
  }),
  serviceRequests: many(serviceRequests),
  notifications: many(notifications),
}));

export const providersRelations = relations(providers, ({ one, many }) => ({
  profile: one(profiles, {
    fields: [providers.profileId],
    references: [profiles.id],
  }),
  providerSkills: many(providerSkills),
  availabilities: many(availability),
  matches: many(requestMatches),
}));

export const skillsRelations = relations(skills, ({ many }) => ({
  providerSkills: many(providerSkills),
}));

export const providerSkillsRelations = relations(providerSkills, ({ one }) => ({
  provider: one(providers, {
    fields: [providerSkills.providerId],
    references: [providers.id],
  }),
  skill: one(skills, {
    fields: [providerSkills.skillId],
    references: [skills.id],
  }),
}));

export const availabilityRelations = relations(availability, ({ one }) => ({
  provider: one(providers, {
    fields: [availability.providerId],
    references: [providers.id],
  }),
}));

export const serviceRequestsRelations = relations(serviceRequests, ({ one, many }) => ({
  seeker: one(profiles, {
    fields: [serviceRequests.seekerProfileId],
    references: [profiles.id],
  }),
  confirmedProvider: one(providers, {
    fields: [serviceRequests.confirmedProviderId],
    references: [providers.id],
  }),
  matches: many(requestMatches),
  automationLogs: many(automationLogs),
}));

export const requestMatchesRelations = relations(requestMatches, ({ one }) => ({
  request: one(serviceRequests, {
    fields: [requestMatches.requestId],
    references: [serviceRequests.id],
  }),
  provider: one(providers, {
    fields: [requestMatches.providerId],
    references: [providers.id],
  }),
}));

export const staffMembers = pgTable('staff_members', {
  id: uuid('id').defaultRandom().primaryKey(),
  firebaseUid: text('firebase_uid').unique(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull(), // 'owner' | 'manager' | 'supervisor'
  status: text('status').notNull().default('active'), // 'active' | 'suspended'
  invitedBy: uuid('invited_by').references((): AnyPgColumn => staffMembers.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  lastLoginAt: timestamp('last_login_at'),
});

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorStaffId: uuid('actor_staff_id').references(() => staffMembers.id, {
    onDelete: 'set null',
  }),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id'),
  details: jsonb('details').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const complaints = pgTable('complaints', {
  id: serial('id').primaryKey(),
  ticketCode: text('ticket_code').notNull().unique(),
  profileId: integer('profile_id').references(() => profiles.id, { onDelete: 'set null' }),
  guestSessionId: text('guest_session_id'),
  reporterName: text('reporter_name').notNull(),
  reporterContact: text('reporter_contact'),
  subject: text('subject').notNull(),
  relatedRequestUuid: text('related_request_uuid'),
  status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'resolved' | 'closed'
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const complaintMessages = pgTable('complaint_messages', {
  id: serial('id').primaryKey(),
  complaintId: integer('complaint_id')
    .references(() => complaints.id, { onDelete: 'cascade' })
    .notNull(),
  senderType: text('sender_type').notNull(), // 'user' | 'staff'
  staffMemberId: uuid('staff_member_id').references(() => staffMembers.id, {
    onDelete: 'set null',
  }),
  senderDisplayName: text('sender_display_name').notNull(),
  senderRole: text('sender_role'), // 'owner' | 'manager' | 'supervisor' | null
  body: text('body').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const staffChatMessages = pgTable('staff_chat_messages', {
  id: serial('id').primaryKey(),
  staffMemberId: uuid('staff_member_id')
    .references(() => staffMembers.id, { onDelete: 'cascade' })
    .notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const staffNotifications = pgTable('staff_notifications', {
  id: serial('id').primaryKey(),
  staffMemberId: uuid('staff_member_id')
    .references(() => staffMembers.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  type: text('type').notNull().default('complaint'), // 'complaint' | 'complaint_message'
  ticketCode: text('ticket_code'),
  complaintId: integer('complaint_id').references(() => complaints.id, { onDelete: 'cascade' }),
  isRead: boolean('is_read').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const pushVapidKeys = pgTable('push_vapid_keys', {
  id: serial('id').primaryKey(),
  keyName: text('key_name').notNull().unique(),
  publicKey: text('public_key').notNull(),
  privateKey: text('private_key').notNull(),
  subject: text('subject').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: serial('id').primaryKey(),
  profileId: integer('profile_id').references(() => profiles.id, { onDelete: 'cascade' }),
  staffMemberId: uuid('staff_member_id').references(() => staffMembers.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

