// Local polling cursor for self-hosted Plane triggers. No secrets.
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import { getDataFile } from '../persistence/loading-store/user-data-path'

const IssueSnapshotSchema = z.object({
  stateId: z.string(),
  stateName: z.string(),
  assigneeIds: z.array(z.string()).default([]),
  updatedAt: z.string(),
  seenCommentIds: z.array(z.string()).default([])
})

const SiteStateSchema = z.object({
  seededAt: z.number().optional(),
  issues: z.record(z.string(), IssueSnapshotSchema).default({})
})

const PlaneTriggerStateSchema = z.object({
  sites: z.record(z.string(), SiteStateSchema).default({})
})

export type PlaneIssueSnapshot = z.infer<typeof IssueSnapshotSchema>
export type PlaneSiteTriggerState = z.infer<typeof SiteStateSchema>
export type PlaneTriggerState = z.infer<typeof PlaneTriggerStateSchema>

export const planeTriggerStatePath = (): string =>
  join(dirname(getDataFile()), 'orca-plane-triggers.json')

export function readPlaneTriggerState(path = planeTriggerStatePath()): PlaneTriggerState {
  try {
    const parsed = PlaneTriggerStateSchema.safeParse(JSON.parse(readFileSync(path, 'utf-8')))
    if (parsed.success) {
      return parsed.data
    }
  } catch {
    // Missing or unreadable state starts fresh and seeds from current issues.
  }
  return { sites: {} }
}

export function writePlaneTriggerState(
  state: PlaneTriggerState,
  path = planeTriggerStatePath()
): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileAtomically(path, `${JSON.stringify(state)}\n`)
}
