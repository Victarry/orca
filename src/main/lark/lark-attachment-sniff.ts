// Filename sanitization, magic-byte/MIME extension sniffing, and @path reference formatting for Lark attachments.
import { sanitizeAgentSessionAttachmentName } from '../../shared/agent-session/agent-session-attachments'
import type { LarkInboundAttachmentSpec } from './lark-message-text'

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'application/json': 'json',
  'application/zip': 'zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'image/svg+xml': 'svg',
  'image/heic': 'heic'
}

export function sanitizeLarkAttachmentName(rawName: string): string {
  const stripped = rawName.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/"/g, '')
  return sanitizeAgentSessionAttachmentName(stripped)
}

export function formatLarkAttachmentReference(storePath: string): string {
  return /[\s"']/.test(storePath) ? `@"${storePath.replace(/"/g, '\\"')}"` : `@${storePath}`
}

function startsWithAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.length < offset + text.length) {
    return false
  }
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) {
      return false
    }
  }
  return true
}

export function sniffNonImageExtension(
  bytes: Uint8Array,
  contentType: string | undefined,
  kind: LarkInboundAttachmentSpec['kind']
): string {
  const mime = contentType?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (startsWithAscii(bytes, '%PDF-')) {
    return 'pdf'
  }
  if (startsWithAscii(bytes, 'OggS')) {
    return 'ogg'
  }
  if (startsWithAscii(bytes, 'fLaC')) {
    return 'flac'
  }
  if (startsWithAscii(bytes, 'RIFF') && startsWithAscii(bytes, 'WAVE', 8)) {
    return 'wav'
  }
  if (
    startsWithAscii(bytes, 'ID3') ||
    (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
  ) {
    return 'mp3'
  }
  if (startsWithAscii(bytes, 'ftyp', 4)) {
    return kind === 'audio' ? 'm4a' : 'mp4'
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return 'webm'
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return MIME_EXTENSIONS[mime] ?? 'zip'
  }
  if (mime && MIME_EXTENSIONS[mime]) {
    return MIME_EXTENSIONS[mime]
  }
  if (kind === 'audio') {
    return 'ogg'
  }
  if (kind === 'media') {
    return 'mp4'
  }
  return kind === 'image' ? 'bin' : ''
}

export function resolveLarkAttachmentFileName(
  spec: LarkInboundAttachmentSpec,
  index: number,
  bytes: Uint8Array,
  contentType: string | undefined,
  imageExt: string | null
): string {
  if (imageExt) {
    if (spec.fileName) {
      const clean = sanitizeLarkAttachmentName(spec.fileName)
      const dot = clean.lastIndexOf('.')
      const existingExt = dot > 0 ? clean.slice(dot + 1).toLowerCase() : ''
      const stem = dot > 0 ? clean.slice(0, dot) : clean
      const ext = imageExt === 'jpg' && existingExt === 'jpeg' ? 'jpeg' : imageExt
      return sanitizeLarkAttachmentName(`${stem}.${ext}`)
    }
    return `image-${index + 1}.${imageExt}`
  }
  if (spec.fileName) {
    const clean = sanitizeLarkAttachmentName(spec.fileName)
    if (clean.includes('.')) {
      return clean
    }
    const ext = sniffNonImageExtension(bytes, contentType, spec.kind)
    return ext ? sanitizeLarkAttachmentName(`${clean}.${ext}`) : clean
  }
  const ext = sniffNonImageExtension(bytes, contentType, spec.kind)
  const prefix =
    spec.kind === 'audio'
      ? 'audio'
      : spec.kind === 'media'
        ? 'video'
        : spec.kind === 'image'
          ? 'attachment'
          : 'file'
  return ext ? `${prefix}-${index + 1}.${ext}` : `${prefix}-${index + 1}`
}

export function fallbackLarkAttachmentDisplayName(
  spec: LarkInboundAttachmentSpec,
  index: number
): string {
  return spec.fileName ? sanitizeLarkAttachmentName(spec.fileName) : `${spec.kind}-${index + 1}`
}
