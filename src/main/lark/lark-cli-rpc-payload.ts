// Helper transformations for Feishu / Lark CLI RPC handlers.
import type {
  LarkCliAppStatus,
  LarkCliFileInputValue
} from '../../shared/rpc-contract/bots-lark-cli-params'
import type { LarkAppRuntimeState } from './lark-host-service'
import type { LarkOutboundFileBytes } from './lark-outbound-files'
import { readStagedLarkOutboundUpload } from './lark-outbound-upload-store'

/** Explicit safe field allowlist for `bots.lark.cliStatus` — never exposes `pairingCode`. */
export function toLarkCliAppStatus(state: LarkAppRuntimeState): LarkCliAppStatus {
  const connectedAt =
    state.wsState === 'connected'
      ? state.wsHistory.toReversed().find((entry) => entry.state === 'connected')?.at
      : undefined
  return {
    appId: state.appId,
    region: state.region,
    wsState: state.wsState,
    ...(state.ownerOpenId ? { ownerOpenId: state.ownerOpenId } : {}),
    ...(state.ownerName ? { ownerName: state.ownerName } : {}),
    ...(state.botOpenId ? { botOpenId: state.botOpenId } : {}),
    ...(state.tenantName ? { tenantName: state.tenantName } : {}),
    ...(state.groupMsgStatus ? { groupMsgStatus: state.groupMsgStatus } : {}),
    ...(connectedAt !== undefined ? { connectedAt } : {}),
    pendingPairing: !state.ownerOpenId
  }
}

export function resolveTransferredFiles(
  inputs: readonly LarkCliFileInputValue[] | undefined,
  ownerKey: string
): { files: LarkOutboundFileBytes[]; uploadIds: string[] } {
  if (!inputs || inputs.length === 0) {
    return { files: [], uploadIds: [] }
  }
  const uploadIds: string[] = []
  const files = inputs.map((item) => {
    if ('contentBase64' in item) {
      return { fileName: item.fileName, bytes: Buffer.from(item.contentBase64, 'base64') }
    }
    uploadIds.push(item.uploadId)
    return readStagedLarkOutboundUpload({
      ownerKey,
      uploadId: item.uploadId,
      fileName: item.fileName,
      consume: false
    })
  })
  return { files, uploadIds }
}
