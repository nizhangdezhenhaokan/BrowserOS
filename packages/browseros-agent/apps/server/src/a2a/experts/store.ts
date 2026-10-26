import type { A2AExpertRemote } from '@browseros/shared/schemas/a2a-agent'
import { and, asc, eq } from 'drizzle-orm'
import { type BrowserOsDatabase, getDb } from '../../lib/db'
import {
  a2aExpertContexts,
  a2aExperts,
  a2aExpertTasks,
} from '../../lib/db/schema'
import { A2AClientError } from '../errors'
import type { Task } from '../sdk/types'

export type ExpertRecord = typeof a2aExperts.$inferSelect
export type ExpertTask = typeof a2aExpertTasks.$inferSelect
export type ExpertContext = typeof a2aExpertContexts.$inferSelect
export interface ExpertStore {
  list(): Promise<ExpertRecord[]>
  get(id: string): Promise<ExpertRecord | null>
  save(record: ExpertRecord, expectedRevision?: string): Promise<void>
  delete(id: string): Promise<boolean>
  context(
    agentId: string,
    conversationId: string,
  ): Promise<ExpertContext | null>
  task(
    agentId: string,
    conversationId: string,
    taskId: string,
  ): Promise<ExpertTask | null>
  remember(
    record: ExpertRecord,
    conversationId: string,
    contextId: string,
    task?: Task,
  ): Promise<void>
}

/** Credentials are available only through server-side records, never public list responses. */
export class DbExpertStore implements ExpertStore {
  constructor(private readonly database?: BrowserOsDatabase) {}
  private get db() {
    return this.database ?? getDb()
  }
  async list() {
    return this.db
      .select()
      .from(a2aExperts)
      .orderBy(asc(a2aExperts.createdAt), asc(a2aExperts.id))
      .all()
  }
  async get(id: string) {
    return (
      this.db.select().from(a2aExperts).where(eq(a2aExperts.id, id)).get() ??
      null
    )
  }
  async save(record: ExpertRecord, expectedRevision?: string) {
    if (expectedRevision !== undefined) {
      const changed = this.db
        .update(a2aExperts)
        .set(record)
        .where(
          and(
            eq(a2aExperts.id, record.id),
            eq(a2aExperts.revision, expectedRevision),
          ),
        )
        .returning()
        .all()
      if (!changed.length)
        throw new A2AClientError(
          'A2A_EXPERT_CHANGED',
          'Expert registration changed; reload before saving',
          409,
        )
    } else this.db.insert(a2aExperts).values(record).run()
  }
  async delete(id: string) {
    return (
      this.db.delete(a2aExperts).where(eq(a2aExperts.id, id)).returning().all()
        .length > 0
    )
  }
  async context(agentId: string, conversationId: string) {
    return (
      this.db
        .select()
        .from(a2aExpertContexts)
        .where(
          and(
            eq(a2aExpertContexts.agentId, agentId),
            eq(a2aExpertContexts.conversationId, conversationId),
          ),
        )
        .get() ?? null
    )
  }
  async task(agentId: string, conversationId: string, taskId: string) {
    return (
      this.db
        .select()
        .from(a2aExpertTasks)
        .where(
          and(
            eq(a2aExpertTasks.agentId, agentId),
            eq(a2aExpertTasks.conversationId, conversationId),
            eq(a2aExpertTasks.taskId, taskId),
          ),
        )
        .get() ?? null
    )
  }
  async remember(
    record: ExpertRecord,
    conversationId: string,
    contextId: string,
    task?: Task,
  ) {
    this.db.transaction((tx) => {
      const current = tx
        .select()
        .from(a2aExperts)
        .where(eq(a2aExperts.id, record.id))
        .get()
      // An in-flight reply must not recreate a removed registration or cross a changed endpoint.
      if (!current || current.revision !== record.revision) return
      if (contextId)
        tx.insert(a2aExpertContexts)
          .values({
            agentId: record.id,
            conversationId,
            revision: record.revision,
            contextId,
          })
          .onConflictDoUpdate({
            target: [
              a2aExpertContexts.agentId,
              a2aExpertContexts.conversationId,
            ],
            set: { contextId, revision: record.revision },
          })
          .run()
      // Routing/state only: do not retain expert artifacts, messages or metadata here.
      const savedTask = task
        ? {
            ...task,
            artifacts: [],
            history: [],
            metadata: undefined,
            status: task.status
              ? { ...task.status, message: undefined }
              : undefined,
          }
        : undefined
      if (savedTask)
        tx.insert(a2aExpertTasks)
          .values({
            agentId: record.id,
            conversationId,
            taskId: savedTask.id,
            revision: record.revision,
            task: savedTask,
          })
          .onConflictDoUpdate({
            target: [
              a2aExpertTasks.agentId,
              a2aExpertTasks.conversationId,
              a2aExpertTasks.taskId,
            ],
            set: { task: savedTask, revision: record.revision },
          })
          .run()
    })
  }
}

export function publicRemote(remote: A2AExpertRemote) {
  const { headers: _headers, ...rest } = remote
  return rest
}
