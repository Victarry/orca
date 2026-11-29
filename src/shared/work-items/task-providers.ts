export type TaskProvider = 'github' | 'gitlab' | 'linear' | 'jira' | 'plane'

export type TaskProviderVisibilityMigrationFlags = {
  visibleTaskProvidersDefaultedForJira: boolean
  visibleTaskProvidersDefaultedForPlane: boolean
}

export const TASK_PROVIDERS: readonly TaskProvider[] = [
  'github',
  'gitlab',
  'linear',
  'jira',
  'plane'
]

const TASK_PROVIDER_SET = new Set<TaskProvider>(TASK_PROVIDERS)

export function isTaskProvider(value: unknown): value is TaskProvider {
  return TASK_PROVIDER_SET.has(value as TaskProvider)
}

export function normalizeTaskProviderSettings(value: {
  visibleTaskProviders: unknown
  defaultTaskSource: unknown
}): { visibleTaskProviders: TaskProvider[]; defaultTaskSource: TaskProvider } {
  const visibleTaskProviders = normalizeVisibleTaskProviders(value.visibleTaskProviders)
  const defaultTaskSource = isTaskProvider(value.defaultTaskSource)
    ? value.defaultTaskSource
    : resolveVisibleTaskProvider('github', visibleTaskProviders)

  if (visibleTaskProviders.includes(defaultTaskSource)) {
    return { visibleTaskProviders, defaultTaskSource }
  }

  // Repair older/drifted profiles whose saved default disappeared from the visible list.
  return {
    defaultTaskSource,
    visibleTaskProviders: TASK_PROVIDERS.filter(
      (provider) => provider === defaultTaskSource || visibleTaskProviders.includes(provider)
    )
  }
}

export function normalizeVisibleTaskProviders(value: unknown): TaskProvider[] {
  if (!Array.isArray(value)) {
    return [...TASK_PROVIDERS]
  }

  const normalized: TaskProvider[] = []
  for (const provider of value) {
    if (!TASK_PROVIDER_SET.has(provider as TaskProvider)) {
      continue
    }
    if (!normalized.includes(provider as TaskProvider)) {
      normalized.push(provider as TaskProvider)
    }
  }

  // Keep a selectable source after hydration or manual settings edits.
  return normalized.length > 0 ? normalized : [...TASK_PROVIDERS]
}

export type TaskProviderAvailability = {
  gitlabInstalled: boolean
  linearConnected: boolean
}

export function filterAvailableTaskProviders(
  visibleProviders: readonly TaskProvider[],
  availability: TaskProviderAvailability
): TaskProvider[] {
  const available = visibleProviders.filter((provider) =>
    isTaskProviderAvailable(provider, availability)
  )

  return available.length > 0 ? available : ['github']
}

export function restoreAvailableDefaultTaskProvider(
  visibleProviders: readonly TaskProvider[],
  availability: TaskProviderAvailability,
  preferredProvider: unknown
): TaskProvider[] {
  const available = filterAvailableTaskProviders(visibleProviders, availability)

  // Retain access to a saved default even when other providers become available.
  if (
    isTaskProvider(preferredProvider) &&
    isTaskProviderAvailable(preferredProvider, availability) &&
    !available.includes(preferredProvider)
  ) {
    return TASK_PROVIDERS.filter(
      (provider) => provider === preferredProvider || available.includes(provider)
    )
  }

  return available
}

function isTaskProviderAvailable(
  provider: TaskProvider,
  availability: TaskProviderAvailability
): boolean {
  if (provider === 'github') {
    return true
  }
  if (provider === 'gitlab') {
    return availability.gitlabInstalled
  }
  // Disconnected Jira and Plane remain visible as their own first-time setup entry points.
  if (provider === 'jira' || provider === 'plane') {
    return true
  }
  return availability.linearConnected
}

export function resolveVisibleTaskProvider(
  preferred: TaskProvider | null | undefined,
  visibleProviders: readonly TaskProvider[]
): TaskProvider {
  if (preferred && visibleProviders.includes(preferred)) {
    return preferred
  }
  return visibleProviders[0] ?? 'github'
}

export function migrateLoadedTaskProviderSettings(
  settings:
    | {
        visibleTaskProviders?: unknown
        defaultTaskSource?: unknown
        visibleTaskProvidersDefaultedForJira?: unknown
        visibleTaskProvidersDefaultedForPlane?: unknown
      }
    | undefined
): { visibleTaskProviders: TaskProvider[]; defaultTaskSource: TaskProvider; migrated: boolean } {
  const raw = normalizeTaskProviderSettings({
    visibleTaskProviders: settings?.visibleTaskProviders,
    defaultTaskSource: settings?.defaultTaskSource
  })
  const defaultedForJira = settings?.visibleTaskProvidersDefaultedForJira === true
  const defaultedForPlane = settings?.visibleTaskProvidersDefaultedForPlane === true
  const next = [...raw.visibleTaskProviders]
  if (!defaultedForJira && !next.includes('jira')) {
    next.push('jira')
  }
  if (!defaultedForPlane && !next.includes('plane')) {
    next.push('plane')
  }
  return {
    ...normalizeTaskProviderSettings({
      visibleTaskProviders: next,
      defaultTaskSource: raw.defaultTaskSource
    }),
    migrated: !defaultedForJira || !defaultedForPlane
  }
}
