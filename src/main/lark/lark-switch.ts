// Feishu/Lark connector gate: respects local override (ORCA_LARK_CONNECTOR / packaged local default),
// falling back to Orca Cloud allowlist capabilities or test rig override.
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { unshippedTestSwitchOn } from '../../shared/app-lifecycle/unshipped-test-switch'
import {
  isActiveCloudFlagOn,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { larkLocalOverride } from './lark-local-switch'

const LARK_CONNECTOR_TEST_SWITCH = 'ORCA_TEST_LARK_CONNECTOR'

export function larkConnectorOn(): boolean {
  return (
    larkLocalOverride() ??
    (isActiveCloudFlagOn(ORCA_CLOUD_LARK_CONNECTOR_FLAG) || larkConnectorForcedForRigs())
  )
}

export function larkConnectorForcedForRigs(): boolean {
  return unshippedTestSwitchOn(LARK_CONNECTOR_TEST_SWITCH)
}

export function onLarkConnectorSwitched(listener: (on: boolean) => void): () => void {
  let on = larkConnectorOn()
  return onTeamCapabilitiesInvalidated(() => {
    const next = larkConnectorOn()
    if (next !== on) {
      on = next
      listener(on)
    }
  })
}
