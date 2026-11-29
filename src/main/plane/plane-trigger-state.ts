// Local polling cursor for self-hosted Plane triggers. No secrets. Uses async fs to avoid blocking main.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getDataFile } from '../persistence/loading-store/user-data-path'

const IssueSnapshotSchema = lazyZodSchema(() =>
  z.object({
    stateId: z.string(),
    stateName: z.string(),
    assigneeIds: z.array(z.string()).default([]),
    updatedAt: z.string(),
    seenCommentIds: z.array(z.string()).default([])
  })
)

const SiteStateSchema = lazyZodSchema(() =>
  z.object({
    seededAt: z.number().optional(),
    issues: z.record(z.string(), IssueSnapshotSchema).default({})
  })
)

const PlaneTriggerStateSchema = lazyZodSchema(() =>
  z.object({
    sites: z.record(z.string(), SiteStateSchema).default({})
  })
)

export type PlaneIssueSnapshot = z.infer<typeof IssueSnapshotSchema>
export type PlaneSiteTriggerState = z.infer<typeof SiteStateSchema>
export type PlaneTriggerState = z.infer<typeof PlaneTriggerStateSchema>

export const planeTriggerStatePath = (): string =>
  join(dirname(getDataFile()), 'orca-plane-triggers.json')

export async function readPlaneTriggerState(
  path = planeTriggerStatePath()
): Promise<PlaneTriggerState> {
  try {
    const raw = await readFile(path, 'utf-8')
    const parsed = PlaneTriggerStateSchema.safeParse(JSON.parse(raw))
    if (parsed.success) {
      return parsed.data
    }
  } catch {
    // Missing or unreadable state starts fresh and seeds from current issues.
  }
  return { sites: {} }
}

export async function writePlaneTriggerState(
  state: PlaneTriggerState,
  path = planeTriggerStatePath()
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(state)}\n`, { encoding: 'utf-8', mode: 0o600 })
  await rename(tmpPath, path)
}
