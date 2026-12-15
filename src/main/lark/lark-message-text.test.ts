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
    ['share_chat', '{"chat_id":"oc_fixture"}'],
    ['location', '{"name":"Office","longitude":"0","latitude":"0"}']
  ])('keeps readable %s content for the agent', (type, content) => {
    expect(extractLarkMessageText(type, content, [])).toBe(content)
  })

  it('extracts readable text from flattened interactive cards', () => {
    expect(
      extractLarkMessageText(
        'interactive',
        '{"title":"Deploy","elements":[[{"tag":"text","text":"ship it"}]]}',
        []
      )
    ).toBe('Deploy\n\nship it')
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

  it('parses Feishu flattened interactive cards (Shape A) with links, mentions, images, and buttons', () => {
    const gitlabCard = JSON.stringify({
      title: 'Pipeline #4821 failed',
      elements: [
        [{ tag: 'text', text: 'Project: orca / branch: main' }],
        [
          { tag: 'text', text: 'Job: ' },
          { tag: 'a', text: 'unit-tests', href: 'https://gitlab.example.com/jobs/4821' }
        ],
        [
          { tag: 'at', user_id: 'ou_alice', user_name: 'Alice' },
          { tag: 'text', text: ' please investigate' }
        ],
        [{ tag: 'hr' }],
        [{ tag: 'img', image_key: 'img_v2_err', alt: { content: 'trace' } }],
        [{ tag: 'button', text: 'Open Pipeline', url: 'https://gitlab.example.com/p/4821' }]
      ]
    })
    const parsed = parseLarkInboundMessage('interactive', gitlabCard, [])
    expect(parsed.unsupportedOnly).toBe(false)
    expect(parsed.attachments).toEqual([])
    expect(parsed.text).toBe(
      [
        'Pipeline #4821 failed',
        'Project: orca / branch: main',
        'Job: [unit-tests](https://gitlab.example.com/jobs/4821)',
        '@Alice please investigate',
        '[image: trace]',
        '[Open Pipeline](https://gitlab.example.com/p/4821)'
      ].join('\n\n')
    )
  })

  it('parses Card JSON 1.0 and 2.0 interactive cards with fields, columns, collapsible panels, notes, and actions', () => {
    const card1 = JSON.stringify({
      header: {
        title: { tag: 'plain_text', content: 'Prod Alert' },
        subtitle: { tag: 'plain_text', content: 'us-east-1' }
      },
      elements: [
        { tag: 'markdown', content: '**OOMKilled** on `api-1`' },
        {
          tag: 'div',
          text: { tag: 'lark_md', content: 'Container restarted 3 times' },
          fields: [
            { is_short: true, text: { tag: 'lark_md', content: '**Service**\napi' } },
            { is_short: true, text: { tag: 'lark_md', content: '**Exit Code**\n137' } }
          ]
        },
        {
          tag: 'column_set',
          columns: [
            { tag: 'column', elements: [{ tag: 'markdown', content: 'Left Col' }] },
            { tag: 'column', elements: [{ tag: 'markdown', content: 'Right Col' }] }
          ]
        },
        { tag: 'hr' },
        { tag: 'note', elements: [{ tag: 'plain_text', content: 'Alertmanager' }] },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: 'View Logs' },
              multi_url: { url: 'https://logs.example.com/1' }
            }
          ]
        }
      ]
    })
    const parsed1 = parseLarkInboundMessage('interactive', card1, [])
    expect(parsed1.text).toContain('Prod Alert')
    expect(parsed1.text).toContain('us-east-1')
    expect(parsed1.text).toContain('**OOMKilled** on `api-1`')
    expect(parsed1.text).toContain('**Service**\napi\n**Exit Code**\n137')
    expect(parsed1.text).toContain('Left Col')
    expect(parsed1.text).toContain('Right Col')
    expect(parsed1.text).toContain('Alertmanager')
    expect(parsed1.text).toContain('[View Logs](https://logs.example.com/1)')

    const card2 = JSON.stringify({
      schema: '2.0',
      header: { title: { tag: 'plain_text', content: 'Build Summary' } },
      body: {
        elements: [
          {
            tag: 'collapsible_panel',
            header: { title: { tag: 'plain_text', content: 'Error Trace' } },
            elements: [{ tag: 'markdown', content: 'TypeError: undefined is not a function' }]
          },
          {
            tag: 'table',
            columns: [
              { name: 'pkg', display_name: 'Package' },
              { name: 'status', display_name: 'Status' }
            ],
            rows: [{ pkg: 'core', status: 'failed' }]
          },
          {
            tag: 'button',
            text: { tag: 'plain_text', content: 'Inspect' },
            behaviors: [{ type: 'open_url', default_url: 'https://ci.example.com/run/9' }]
          }
        ]
      }
    })
    const parsed2 = parseLarkInboundMessage('interactive', card2, [])
    expect(parsed2.text).toContain('Build Summary')
    expect(parsed2.text).toContain('Error Trace')
    expect(parsed2.text).toContain('TypeError: undefined is not a function')
    expect(parsed2.text).toContain('Package: core | Status: failed')
    expect(parsed2.text).toContain('[Inspect](https://ci.example.com/run/9)')
  })

  it('extracts note.elements recursively inside flattened 2D interactive cards preserving text and link order', () => {
    const flattenedWithNote = JSON.stringify({
      title: 'CI notification',
      elements: [
        [
          {
            tag: 'note',
            elements: [
              { tag: 'text', text: 'Build failed at compile ' },
              { tag: 'a', text: 'View job', href: 'https://ci.example.com/jobs/77' },
              {
                tag: 'note',
                elements: [{ tag: 'text', text: 'stage=linux' }]
              }
            ]
          }
        ]
      ]
    })
    const parsed = parseLarkInboundMessage('interactive', flattenedWithNote, [])
    expect(parsed.text).toBe(
      'CI notification\n\nBuild failed at compile [View job](https://ci.example.com/jobs/77) stage=linux'
    )
  })

  it('gracefully falls back for malformed plain text, never leaks callback JSON for empty cards, caps >24 KiB cards, and recognizes merge_forward', () => {
    expect(parseLarkInboundMessage('interactive', 'not valid json {', [])).toEqual({
      text: 'not valid json {',
      attachments: [],
      unsupportedOnly: false
    })
    expect(parseLarkInboundMessage('interactive', '{}', [])).toEqual({
      text: '[interactive]',
      attachments: [],
      unsupportedOnly: false
    })
    const callbackOnlyCard = JSON.stringify({
      elements: [
        {
          tag: 'action',
          actions: [{ tag: 'button', value: { callback_secret: 'secret_value_123' } }]
        }
      ]
    })
    const callbackParsed = parseLarkInboundMessage('interactive', callbackOnlyCard, [])
    expect(callbackParsed.text).toBe('[interactive]')
    expect(callbackParsed.text).not.toContain('secret_value_123')
    const huge = JSON.stringify({
      title: 'Huge',
      elements: [[{ tag: 'text', text: 'x'.repeat(30_000) }]]
    })
    const hugeParsed = parseLarkInboundMessage('interactive', huge, [])
    expect(hugeParsed.text.length).toBeLessThanOrEqual(24 * 1024)
    expect(hugeParsed.text).toContain('... [truncated]')

    expect(parseLarkInboundMessage('merge_forward', 'Merged and Forwarded Message', [])).toEqual({
      text: '[Merged and forwarded messages]',
      attachments: [],
      unsupportedOnly: false
    })
  })
})
