import { describe, expect, it } from 'vitest'
import { extractLarkMessageText, parseLarkInboundMessage } from './lark-message-text'

describe('extractLarkMessageText', () => {
  it.each([
    ['image', '{"image_key":"img_v2_fixture"}'],
    ['file', '{"file_key":"file_v2_fixture","file_name":"example.txt"}'],
    ['audio', '{"file_key":"file_v2_fixture","duration":2000}'],
    ['media', '{"file_key":"file_v2_fixture","image_key":"img_v2_fixture","duration":2000}'],
    ['sticker', '{"file_key":"file_v2_fixture"}']
  ])('does not turn %s metadata into a prompt', (type, content) => {
    expect(extractLarkMessageText(type, content, [])).toBeNull()
  })

  it.each([
    ['interactive', '{"title":"Deploy","elements":[[{"tag":"text","text":"ship it"}]]}'],
    ['share_chat', '{"chat_id":"oc_fixture"}'],
    ['location', '{"name":"Office","longitude":"0","latitude":"0"}']
  ])('keeps readable %s content for the agent', (type, content) => {
    expect(extractLarkMessageText(type, content, [])).toBe(content)
  })

  it('removes only the complete bot mention key and keeps line breaks', () => {
    const mentions = [
      { key: '@_user_1', openId: 'ou_bot', name: 'Scout' },
      { key: '@_user_10', openId: 'ou_maya', name: 'Maya' }
    ]
    const content = JSON.stringify({ text: '@_user_1 hi @_user_10\n  if ready:\n    run()' })
    expect(extractLarkMessageText('text', content, mentions, 'ou_bot')).toBe(
      'hi @_user_10\n  if ready:\n    run()'
    )
  })
})

describe('extractLarkMessageText post anchors', () => {
  const post = (nodes: unknown[]) => JSON.stringify({ title: '', content: [nodes] })

  it('keeps an anchor destination beside a different label', () => {
    const content = post([
      { tag: 'text', text: 'Summarize ' },
      { tag: 'a', text: 'this document', href: 'https://example.com/design' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe(
      'Summarize this document (https://example.com/design)'
    )
  })

  it('does not repeat a destination that is already the label', () => {
    const content = post([{ tag: 'a', text: 'https://x.test', href: 'https://x.test' }])
    expect(extractLarkMessageText('post', content, [])).toBe('https://x.test')
  })

  it('emits the destination alone for an anchor without a visible label', () => {
    const content = post([
      { tag: 'text', text: 'see ' },
      { tag: 'a', href: 'https://example.com/bare' },
      { tag: 'text', text: ' and ' },
      { tag: 'a', text: '  ', href: 'https://example.com/blank' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe(
      'see https://example.com/bare and https://example.com/blank'
    )
  })

  it('places the destination before trailing label whitespace', () => {
    const content = post([
      { tag: 'text', text: 'See ' },
      { tag: 'a', text: 'spec ', href: 'https://example.com/spec' },
      { tag: 'text', text: 'first' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe(
      'See spec (https://example.com/spec) first'
    )
  })

  it('ignores a missing, empty or non-string destination', () => {
    const content = post([
      { tag: 'a', text: 'one ' },
      { tag: 'a', text: 'two ', href: '' },
      { tag: 'a', text: 'three', href: 42 }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe('one two three')
  })

  it('leaves image nodes without text', () => {
    const content = post([
      { tag: 'text', text: 'look' },
      { tag: 'img', image_key: 'img_v2_123', href: 'https://example.com/img' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe('look')
  })
})

describe('parseLarkInboundMessage', () => {
  it('extracts image, file, audio, and media attachments while keeping sticker unsupported', () => {
    expect(
      parseLarkInboundMessage('image', JSON.stringify({ image_key: 'img_v3_001' }), [])
    ).toEqual({
      text: '',
      attachments: [{ kind: 'image', fileKey: 'img_v3_001', resourceType: 'image' }],
      unsupportedOnly: false
    })

    expect(
      parseLarkInboundMessage(
        'file',
        JSON.stringify({ file_key: 'file_v3_001', file_name: 'report.pdf' }),
        []
      )
    ).toEqual({
      text: '',
      attachments: [
        { kind: 'file', fileKey: 'file_v3_001', resourceType: 'file', fileName: 'report.pdf' }
      ],
      unsupportedOnly: false
    })

    expect(
      parseLarkInboundMessage(
        'audio',
        JSON.stringify({ file_key: 'file_v3_audio', duration: 3200 }),
        []
      )
    ).toEqual({
      text: '',
      attachments: [
        { kind: 'audio', fileKey: 'file_v3_audio', resourceType: 'file', durationMs: 3200 }
      ],
      unsupportedOnly: false
    })

    expect(
      parseLarkInboundMessage(
        'media',
        JSON.stringify({
          file_key: 'file_v3_video',
          image_key: 'img_v3_cover',
          file_name: 'demo.mp4',
          duration: 5000
        }),
        []
      )
    ).toEqual({
      text: '',
      attachments: [
        {
          kind: 'media',
          fileKey: 'file_v3_video',
          resourceType: 'file',
          fileName: 'demo.mp4',
          durationMs: 5000,
          coverImageKey: 'img_v3_cover'
        }
      ],
      unsupportedOnly: false
    })

    expect(
      parseLarkInboundMessage('sticker', JSON.stringify({ file_key: 'sticker_1' }), [])
    ).toEqual({
      text: '',
      attachments: [],
      unsupportedOnly: true
    })
  })

  it('extracts text and embedded img/media in order from both flat and localized post payloads', () => {
    const localized = JSON.stringify({
      zh_cn: {
        title: '报错截图',
        content: [
          [
            { tag: 'at', user_id: 'ou_bot', text: '@_user_1' },
            { tag: 'text', text: ' 帮我看下这两张图' }
          ],
          [{ tag: 'img', image_key: 'img_v3_a' }],
          [{ tag: 'media', file_key: 'file_v3_clip', image_key: 'img_v3_clip_cover' }],
          [{ tag: 'img', image_key: 'img_v3_b' }]
        ]
      }
    })
    const parsed = parseLarkInboundMessage(
      'post',
      localized,
      [{ key: '@_user_1', openId: 'ou_bot', name: 'Scout' }],
      'ou_bot'
    )
    expect(parsed).toEqual({
      text: '报错截图\n 帮我看下这两张图',
      attachments: [
        { kind: 'image', fileKey: 'img_v3_a', resourceType: 'image' },
        {
          kind: 'media',
          fileKey: 'file_v3_clip',
          resourceType: 'file',
          coverImageKey: 'img_v3_clip_cover'
        },
        { kind: 'image', fileKey: 'img_v3_b', resourceType: 'image' }
      ],
      unsupportedOnly: false
    })

    const flat = JSON.stringify({
      title: 'Specs',
      content: [[{ tag: 'text', text: 'See figure' }], [{ tag: 'img', image_key: 'img_v3_flat' }]]
    })
    expect(parseLarkInboundMessage('post', flat, [])).toEqual({
      text: 'Specs\nSee figure',
      attachments: [{ kind: 'image', fileKey: 'img_v3_flat', resourceType: 'image' }],
      unsupportedOnly: false
    })
  })
})
