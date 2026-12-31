const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')

process.env.ORIGINS = 'example.com,*.example.org'
const generateScript = require('../login_script.js')
const { parseOrigins, originMatches, serializeForScript } = generateScript

function extractScriptContent (html) {
  const match = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(match, 'Generated HTML must contain a <script> tag')
  return match[1]
}

function runPopupScript (html, { hasOpener = true } = {}) {
  const code = extractScriptContent(html)
  const postedMessages = []
  const listeners = new Map()
  const removedListeners = []
  const body = { textContent: '' }

  const windowObj = {
    opener: hasOpener
      ? { postMessage: (msg, targetOrigin) => postedMessages.push({ msg, targetOrigin }) }
      : null,
    addEventListener: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
    },
    removeEventListener: (event, fn) => {
      removedListeners.push({ event, fn })
      const arr = listeners.get(event) || []
      listeners.set(event, arr.filter(item => item !== fn))
    }
  }

  const sandbox = {
    window: windowObj,
    document: { body },
    console: { log: () => {}, error: () => {} }
  }

  vm.runInNewContext(code, sandbox)

  return {
    postedMessages,
    removedListeners,
    body,
    dispatchMessage: (eventObj) => {
      const current = [...(listeners.get('message') || [])]
      for (const fn of current) {
        fn(eventObj)
      }
    },
    activeMessageListenerCount: () => (listeners.get('message') || []).length
  }
}

describe('parseOrigins', () => {
  it('accepts valid single, multiple, wildcard, port, and localhost origins', () => {
    assert.deepEqual(parseOrigins('example.com'), ['example.com'])
    assert.deepEqual(
      parseOrigins('www.my_organisation.com, *.my_organisation.com , localhost:3000, 127.0.0.1:8080'),
      ['www.my_organisation.com', '*.my_organisation.com', 'localhost:3000', '127.0.0.1:8080']
    )
    assert.deepEqual(parseOrigins('*.*.Example.COM:8443'), ['*.*.example.com:8443'])
    assert.deepEqual(parseOrigins('a.b.co,localhost'), ['a.b.co', 'localhost'])
  })

  it('rejects missing, empty, overly broad, regex, protocol, or malformed origins', () => {
    const invalidInputs = [
      undefined,
      '',
      '   ',
      '*',
      '*.com',
      'foo.*.com',
      '.*.my_organisation.com',
      'https://example.com',
      'http://localhost:3000',
      'example.com,',
      ',example.com',
      'example.com:0',
      'example.com:70000',
      'example.com:abc',
      'example.com/path',
      '-bad.example.com'
    ]

    for (const input of invalidInputs) {
      assert.throws(
        () => parseOrigins(input),
        /process\.env\.ORIGINS MUST be/,
        `Expected parseOrigins(${JSON.stringify(input)}) to throw`
      )
    }
  })
})

describe('originMatches', () => {
  it('matches exact and wildcard origins case-insensitively and handles ports', () => {
    const origins = parseOrigins('example.com, *.my_org.com, *.*.multi.org, localhost:8080, *.dev.example.com:3000')

    assert.equal(originMatches(origins, 'https://example.com'), true)
    assert.equal(originMatches(origins, 'http://EXAMPLE.COM'), true)
    assert.equal(originMatches(origins, 'https://app.my_org.com'), true)
    assert.equal(originMatches(origins, 'https://a.b.multi.org'), true)
    assert.equal(originMatches(origins, 'http://localhost:8080'), true)
    assert.equal(originMatches(origins, 'https://cms.dev.example.com:3000'), true)
  })

  it('rejects suffix/prefix bypasses and mismatched ports or depth', () => {
    const origins = parseOrigins('example.com, *.example.com')

    assert.equal(originMatches(origins, 'https://evil.example.com.attacker.org'), false)
    assert.equal(originMatches(origins, 'https://attacker-example.com'), false)
    assert.equal(originMatches(origins, 'https://a.b.example.com'), false)
    assert.equal(originMatches(origins, 'https://sub.example.com:8080'), false)
    assert.equal(originMatches(origins, 'https://example.com:8080'), false)
    assert.equal(originMatches(origins, ''), false)
  })
})

describe('generateScript popup execution', () => {
  it('completes handshake for allowed wildcard origin and removes listener afterwards', () => {
    const origins = parseOrigins('example.com, *.my_org.com')
    const html = generateScript('github', 'success', { token: 'secret-token', provider: 'github' }, origins)
    const runtime = runPopupScript(html)

    // Initial handshake message sent to parent
    assert.deepEqual(runtime.postedMessages, [
      { msg: 'authorizing:github', targetOrigin: '*' }
    ])
    assert.equal(runtime.activeMessageListenerCount(), 1)

    // Parent replies from allowed wildcard origin
    runtime.dispatchMessage({ origin: 'https://cms.my_org.com' })

    assert.equal(runtime.postedMessages.length, 2)
    assert.deepEqual(runtime.postedMessages[1], {
      msg: 'authorization:github:success:{"token":"secret-token","provider":"github"}',
      targetOrigin: 'https://cms.my_org.com'
    })
    assert.equal(runtime.activeMessageListenerCount(), 0)

    // Subsequent message should not re-trigger
    runtime.dispatchMessage({ origin: 'https://cms.my_org.com' })
    assert.equal(runtime.postedMessages.length, 2)
  })

  it('blocks disallowed origins and wildcard suffix bypass attempts inside the browser script', () => {
    const origins = parseOrigins('*.example.com')
    const html = generateScript('github', 'success', { token: 'secret-token', provider: 'github' }, origins)
    const runtime = runPopupScript(html)

    runtime.dispatchMessage({ origin: 'https://evil.example.com.attacker.org' })
    runtime.dispatchMessage({ origin: 'https://attacker.org' })

    // Only the initial authorizing handshake was sent
    assert.equal(runtime.postedMessages.length, 1)
    assert.equal(runtime.activeMessageListenerCount(), 1)
  })

  it('safely serializes payloads containing quotes, backslashes, newlines, and </script>', () => {
    const trickyContent = {
      message: "can't parse \"json\" \\ </script><script>alert(1)</script>\nline2"
    }
    const origins = parseOrigins('localhost:3000')
    const html = generateScript('github', 'error', trickyContent, origins)

    // Must not contain raw closing </script> inside the script block
    const scriptMatches = html.match(/<\/script>/g) || []
    assert.equal(scriptMatches.length, 1)
    assert.equal(serializeForScript('</script>').includes('</script>'), false)

    const runtime = runPopupScript(html)
    runtime.dispatchMessage({ origin: 'http://localhost:3000' })

    assert.equal(runtime.postedMessages.length, 2)
    assert.equal(
      runtime.postedMessages[1].msg,
      `authorization:github:error:${JSON.stringify(trickyContent)}`
    )
  })

  it('handles missing window.opener gracefully without throwing', () => {
    const origins = parseOrigins('example.com')
    const html = generateScript('github', 'success', { token: 'abc', provider: 'github' }, origins)
    const runtime = runPopupScript(html, { hasOpener: false })

    assert.equal(runtime.postedMessages.length, 0)
    assert.equal(runtime.activeMessageListenerCount(), 0)
    assert.match(runtime.body.textContent, /Authentication failed/)
  })
})
