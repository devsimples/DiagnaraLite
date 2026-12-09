import { sql } from 'drizzle-orm'
import { bigint, boolean, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

export const pipelines = pgTable('pipelines', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  yaml: text('yaml').notNull(),
  status: text('status', { enum: ['draft', 'active', 'paused', 'error'] }).notNull().default('draft'),
  sourceCursor: jsonb('source_cursor'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})

export const ticks = pgTable('ticks', {
  id: uuid('id').primaryKey().defaultRandom(),
  pipelineId: uuid('pipeline_id').notNull().references(() => pipelines.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  eventsFetched: integer('events_fetched').notNull().default(0),
  newSignatures: integer('new_signatures').notNull().default(0),
  error: text('error')
})

export const signatures = pgTable('signatures', {
  id: uuid('id').primaryKey().defaultRandom(),
  fingerprint: text('fingerprint').notNull().unique(),
  firstPipelineId: uuid('first_pipeline_id').references(() => pipelines.id, { onDelete: 'set null' }),
  service: text('service'),
  env: text('env'),
  errorKind: text('error_kind'),
  normalizedMessage: text('normalized_message').notNull(),
  sampleEvents: jsonb('sample_events').notNull().default(sql`'[]'::jsonb`),
  occurrences: bigint('occurrences', { mode: 'number' }).notNull().default(1),
  firstSeen: timestamp('first_seen', { withTimezone: true }).notNull(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull(),
  baseline: boolean('baseline').notNull().default(false),
  status: text('status').notNull().default('new'),
  verdict: jsonb('verdict'),
  jiraKey: text('jira_key'),
  jiraUrl: text('jira_url'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  /** Status the signature had when an investigation took it, such as `regression`. Restored when the investigation ends without a verdict. */
  statusBeforeInvestigation: text('status_before_investigation'),
  /** `log` for errors the poll found, `finding` for what a review reported (ADR 0011). */
  kind: text('kind', { enum: ['log', 'finding'] }).notNull().default('log'),
  /** Latest five-item evidence of a finding. */
  evidence: jsonb('evidence'),
  /** Query that tells whether a finding is still live, run by the next pre-check. */
  recheck: jsonb('recheck'),
  /** Version that carries the fix of a finding, when known. */
  fixVersion: text('fix_version'),
  /** When Lite recorded the card. Rows from before this column take their first_seen. */
  createdAt: createdAt()
})

export const signatureHits = pgTable(
  'signature_hits',
  {
    signatureId: uuid('signature_id').notNull().references(() => signatures.id, { onDelete: 'cascade' }),
    bucket: timestamp('bucket', { withTimezone: true }).notNull(),
    count: integer('count').notNull()
  },
  (t) => [primaryKey({ columns: [t.signatureId, t.bucket] })]
)

export const runs = pgTable(
  'runs',
  {
    /** Same value as the Claude Code session id. A Copilot session will get its own id column (story 003, slice C). */
    id: uuid('id').primaryKey(),
    pipelineId: uuid('pipeline_id').references(() => pipelines.id, { onDelete: 'set null' }),
    signatureId: uuid('signature_id').references(() => signatures.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['investigation', 'general_chat', 'review'] }).notNull(),
    status: text('status').notNull(),
    cwd: text('cwd').notNull(),
    /** True once Claude has written a transcript, so later turns must use --resume. */
    sessionCreated: boolean('session_created').notNull().default(false),
    /** Flags the run was started with, reused on every resume so permissions do not change mid-run. */
    launchSpec: jsonb('launch_spec'),
    /** Full model id Claude Code reported in the session's init event, such as `claude-sonnet-5-5`. */
    model: text('model'),
    /** AI provider the run started with (story 003). Null while queued. A run of another provider than the active one is read-only. */
    provider: text('provider', { enum: ['claude-code', 'copilot'] }),
    /** Queue order: lower first. Signatures beyond the per-tick limit get 1. */
    priority: integer('priority').notNull().default(0),
    /** Set by the link_ticket tool. A verdict that reports a ticket without it needs the engineer's attention. */
    linkedTicketKey: text('linked_ticket_key'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    costUsd: numeric('cost_usd', { mode: 'number' }),
    turns: integer('turns'),
    result: jsonb('result'),
    error: text('error'),
    createdAt: createdAt()
  },
  (t) => [index('runs_status_idx').on(t.status), index('runs_created_idx').on(t.createdAt), index('runs_signature_idx').on(t.signatureId)]
)

export const runEvents = pgTable(
  'run_events',
  {
    runId: uuid('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt()
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })]
)

export const humanRequests = pgTable('human_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  runId: uuid('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  question: text('question').notNull(),
  answer: text('answer'),
  createdAt: createdAt(),
  answeredAt: timestamp('answered_at', { withTimezone: true })
})

/** Local stand-in for Jira while the prototype must not create real tickets (ADR 0008). */
export const sandboxIssues = pgTable(
  'sandbox_issues',
  {
    key: text('key').primaryKey(),
    project: text('project').notNull(),
    number: integer('number').notNull(),
    type: text('type').notNull(),
    summary: text('summary').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('Open'),
    labels: jsonb('labels').notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt()
  },
  (t) => [unique('sandbox_issues_project_number').on(t.project, t.number)]
)

export const sandboxComments = pgTable('sandbox_comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  issueKey: text('issue_key').notNull().references(() => sandboxIssues.key, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  createdAt: createdAt()
})

/** One scheduled review of a `kind: review` pipeline (ADR 0011): its window, pre-check and result. */
export const reviews = pgTable(
  'reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pipelineId: uuid('pipeline_id').references(() => pipelines.id, { onDelete: 'cascade' }),
    /** The Claude session, or null when the pre-check found nothing to review. */
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    status: text('status', { enum: ['prechecking', 'skipped_no_changes', 'reviewing', 'done', 'failed'] }).notNull(),
    trigger: text('trigger', { enum: ['schedule', 'manual'] }).notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    windowEnd: timestamp('window_end', { withTimezone: true }).notNull(),
    precheck: jsonb('precheck'),
    result: jsonb('result'),
    reportMarkdown: text('report_markdown'),
    /** Folder with REPORT.md and the drafts of this review. */
    folder: text('folder'),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true })
  },
  (t) => [index('reviews_pipeline_idx').on(t.pipelineId, t.createdAt)]
)
