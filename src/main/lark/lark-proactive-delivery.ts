// Unified proactive Feishu/Lark outbound delivery (CLI send, bot reply, and Automation results).
import { parseLarkAutomationTarget } from '../../shared/automations/lark-results-target'
import { botLarkApps, type Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { LarkWorkerDispatchContext } from './lark-cli-caller'
import {
  clearLarkPartialDeliveriesForTests,
  deliverLarkTextPart,
  getOrCreateLarkPartialDelivery,
  hashLarkDeliveryPayload
} from './lark-delivery-ledger'
import type { LarkHostService } from './lark-host-service'
import {
  postLarkOutboundMessage,
  postUploadedOutboundFiles,
  prepareOutboundFiles,
  toLarkLowLevelDestination,
  uploadPreparedOutboundFiles,
  type LarkOutboundFileBytes,
  type LarkOutboundUploadedFile
} from './lark-outbound-files'
import {
  assertLarkSessionActionAllowed,
  resolveAndGuardLarkDestination,
  resolveAndGuardLarkMessageDestination,
  type LarkSessionTurnReader
} from './lark-proactive-guard'
import {
  parseLarkTargetInput,
  resolveLarkAppAndClient,
  type LarkAppLookupHost,
  type ResolvedLarkDestination
} from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'
import { larkConnectorOn } from './lark-switch'

export { clearLarkPartialDeliveriesForTests }
export {
  LARK_OUTBOUND_MAX_FILE_BYTES,
  LARK_OUTBOUND_MAX_IMAGE_BYTES,
  LARK_OUTBOUND_MAX_TOTAL_BYTES,
  type LarkOutboundFileBytes,
  type LarkOutboundUploadedFile
} from './lark-outbound-files'
export { normalizeLarkEmoji, parseLarkMessageRef } from './lark-proactive-target'

export type LarkProactiveSendResult = {
  appId: string
  target: string
  receiveIdType: 'open_id' | 'chat_id' | 'reply'
  receiveId: string
  threadId?: string
  messageIds: string[]
  uploadedFiles: LarkOutboundUploadedFile[]
  truncatedToReplyMd?: boolean
}

export async function deliverLarkPayload(input: {
  client: Pick<LarkRestClient, 'sendMessage' | 'replyMessage' | 'uploadImage' | 'uploadFile'>
  appId: string
  botName: string
  destination: ResolvedLarkDestination
  text?: string
  files?: readonly LarkOutboundFileBytes[]
  filePaths?: readonly string[]
  allowedFileRoots?: readonly string[]
  mode?: 'card' | 'plain'
  title?: string
  replyTo?: string
  replyId?: string
}): Promise<LarkProactiveSendResult> {
  const trimmedText = input.text?.trim() ?? ''
  const rawFilePaths = input.filePaths ?? []
  const rawFiles = input.files ?? []
  if (!trimmedText && rawFilePaths.length === 0 && rawFiles.length === 0) {
    throw new Error('Provide text or at least one --file attachment to send.')
  }
  const preparedFiles = await prepareOutboundFiles(rawFilePaths, {
    files: rawFiles,
    allowedRoots: input.allowedFileRoots
  })
  const dest = toLarkLowLevelDestination(input.destination, input.replyTo)
  const destKey =
    dest.kind === 'reply'
      ? `reply:${dest.messageId}:${dest.replyInThread ? 'thread' : 'chat'}`
      : `${dest.receiveIdType}:${dest.receiveId}`
  const mode = input.mode ?? 'card'
  const contentHash = hashLarkDeliveryPayload({
    mode,
    title: input.title,
    trimmedText,
    files: preparedFiles
  })
  const ledger = input.replyId
    ? getOrCreateLarkPartialDelivery(`${input.appId}:${input.replyId}`, { destKey, contentHash })
    : undefined

  // Complete all attachment uploads (with spec downgrade) BEFORE posting the first visible text card.
  const uploadedRefs = await uploadPreparedOutboundFiles({
    client: input.client,
    files: preparedFiles,
    alreadyUploaded: ledger?.uploadedAttachments,
    alreadyDelivered: ledger?.attachments
  })

  const { messageIds, truncatedToReplyMd } = await deliverLarkTextPart({
    client: input.client,
    dest,
    botName: input.botName,
    trimmedText,
    mode,
    title: input.title,
    replyId: input.replyId,
    ledger
  })

  const uploadedFiles = await postUploadedOutboundFiles({
    uploaded: uploadedRefs,
    replyId: input.replyId,
    alreadyDelivered: ledger?.attachments,
    post: (msgType, content, uuid) =>
      postLarkOutboundMessage(input.client, dest, msgType, content, uuid)
  })
  for (const uploaded of uploadedFiles) {
    if (uploaded.messageId) {
      messageIds.push(uploaded.messageId)
    }
  }

  return {
    appId: input.appId,
    target: input.destination.label,
    receiveIdType: input.replyTo ? 'reply' : input.destination.receiveIdType,
    receiveId: input.replyTo ?? input.destination.receiveId,
    ...(input.destination.kind === 'thread' ? { threadId: input.destination.threadId } : {}),
    messageIds,
    uploadedFiles,
    ...(truncatedToReplyMd ? { truncatedToReplyMd: true } : {})
  }
}

export type LarkProactiveSendInput = {
  host: LarkAppLookupHost & Pick<LarkHostService, 'stateStore'>
  bot: Pick<Bot, 'id' | 'name' | 'members' | 'larkApps'>
  target: string
  appId?: string
  text?: string
  files?: readonly LarkOutboundFileBytes[]
  /** Deferred materializer invoked strictly AFTER session and destination authorization succeed. */
  loadFiles?: () => Promise<readonly LarkOutboundFileBytes[]>
  filePaths?: readonly string[]
  allowedFileRoots?: readonly string[]
  mode?: 'card' | 'plain'
  replyTo?: string
  title?: string
  replyId?: string
  callerSessionId?: string
  workerDispatch?: LarkWorkerDispatchContext
  enforceWhitelist?: boolean
} & (
  | { runtime?: OrcaRuntimeService; readTurn?: undefined }
  | { runtime: Pick<OrcaRuntimeService, 'lookAround'>; readTurn: LarkSessionTurnReader }
)

export async function deliverLarkProactive(
  input: LarkProactiveSendInput
): Promise<LarkProactiveSendResult> {
  const sessionContext =
    input.callerSessionId && input.runtime
      ? await assertLarkSessionActionAllowed(
          input.readTurn !== undefined
            ? {
                runtime: input.runtime,
                callerSessionId: input.callerSessionId,
                verb: 'write',
                workerDispatch: input.workerDispatch,
                stateStore: input.host.stateStore,
                readTurn: input.readTurn
              }
            : {
                runtime: input.runtime,
                callerSessionId: input.callerSessionId,
                verb: 'write',
                workerDispatch: input.workerDispatch,
                stateStore: input.host.stateStore
              }
        )
      : undefined
  const parsedTarget = parseLarkTargetInput(input.target, input.appId)
  const { app, client } = await resolveLarkAppAndClient(input.host, input.bot, parsedTarget.appId)
  const enforceWhitelist = input.enforceWhitelist ?? Boolean(input.callerSessionId)
  const destination = input.replyTo
    ? await resolveAndGuardLarkMessageDestination({
        bot: input.bot,
        app,
        client,
        stateStore: input.host.stateStore,
        messageId: input.replyTo,
        nominalTarget: parsedTarget,
        enforceWhitelist,
        sessionContext
      })
    : await resolveAndGuardLarkDestination({
        bot: input.bot,
        app,
        client,
        stateStore: input.host.stateStore,
        target: parsedTarget,
        enforceWhitelist,
        sessionContext
      })
  const materializedFiles = input.loadFiles ? await input.loadFiles() : input.files
  return deliverLarkPayload({
    client,
    appId: app.appId,
    botName: input.bot.name,
    destination,
    text: input.text,
    files: materializedFiles,
    filePaths: input.filePaths,
    allowedFileRoots: input.allowedFileRoots,
    mode: input.mode ?? 'card',
    title: input.title,
    replyTo: input.replyTo,
    replyId: input.replyId
  })
}

export async function deliverAutomationToLark(
  runtime: Pick<OrcaRuntimeService, 'larkHost' | 'ensureLarkHost'>,
  bot: Pick<Bot, 'id' | 'name' | 'members' | 'larkApps'>,
  targetRaw: string,
  text: string,
  automationName?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!larkConnectorOn()) {
    return { ok: false, error: 'Feishu / Lark connector is disabled on this host.' }
  }
  const host = (await runtime.ensureLarkHost?.().catch(() => null)) ?? runtime.larkHost
  if (!host) {
    return { ok: false, error: 'Feishu / Lark connector host is not ready.' }
  }
  const parsed = parseLarkAutomationTarget(targetRaw)
  if (!parsed) {
    return {
      ok: false,
      error: `Invalid Feishu / Lark automation target "${targetRaw}". Use lark:owner, lark:<chatId>, lark:<appId>:owner, or lark:<appId>:<chatId>.`
    }
  }
  const configuredApps = bot.larkApps !== undefined ? botLarkApps(bot) : null
  let effectiveAppId = parsed.appId
  if (parsed.appId) {
    if (configuredApps !== null && !configuredApps.some((entry) => entry.appId === parsed.appId)) {
      return {
        ok: false,
        error: `Feishu / Lark app "${parsed.appId}" is no longer bound to bot "${bot.name}".`
      }
    }
  } else if (configuredApps !== null) {
    if (configuredApps.length === 0) {
      return {
        ok: false,
        error: `Bot "${bot.name}" has no bound Feishu / Lark app for unqualified target "${parsed.target}".`
      }
    }
    if (configuredApps.length > 1) {
      return {
        ok: false,
        error: `Bot "${bot.name}" has multiple Feishu / Lark apps; update this automation target to <appId>:${parsed.target}.`
      }
    }
    effectiveAppId = configuredApps[0]!.appId
  }
  try {
    await deliverLarkProactive({
      host,
      bot,
      target: parsed.target,
      appId: effectiveAppId,
      text,
      mode: 'card',
      title: automationName,
      enforceWhitelist: true
    })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to deliver result to Feishu / Lark.'
    }
  }
}
