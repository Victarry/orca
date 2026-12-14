// Local direct-connect switch for Feishu/Lark: works in packaged Desktop and headless orcad
// without mutating Orca Cloud capabilities, while preserving upstream Vitest defaults.
export function larkLocalOverride(env: NodeJS.ProcessEnv = process.env): boolean | null {
  const raw = env.ORCA_LARK_CONNECTOR?.trim().toLowerCase()
  if (raw === '1' || raw === 'true') {
    return true
  }
  if (raw === '0' || raw === 'false') {
    return false
  }
  if (env.VITEST) {
    return null
  }
  return true
}
