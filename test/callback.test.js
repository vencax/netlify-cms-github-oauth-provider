const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')

// Ensure login_script.js module load succeeds even if ORIGINS is unset in test runner
const originalOrigins = process.env.ORIGINS
if (!process.env.ORIGINS) {
  process.env.ORIGINS = 'example.com'
}

const createCallbackMiddleware = require('../callback.js')

describe('callback middleware', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.REDIRECT_URL
    delete process.env.OAUTH_CLIENT_ID
    delete process.env.OAUTH_CLIENT_SECRET
    delete globalThis.content
  })

  afterEach(() => {
    for (const key of ['REDIRECT_URL', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET']) {
      if (originalEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = originalEnv[key]
      }
    }
    if (originalOrigins === undefined) {
      delete process.env.ORIGINS
    } else {
      process.env.ORIGINS = originalOrigins
    }
    delete globalThis.content
  })

  it('extracts access_token from simple-oauth2 v5 AccessToken without leaking global content', async () => {
    let capturedOptions = null
    const oauth2 = {
      getToken: async (options) => {
        capturedOptions = options
        return { token: { access_token: 'tok-123', token_type: 'bearer' } }
      }
    }

    let scriptArgs = null
    const fakeGenerateScript = (provider, message, content) => {
      scriptArgs = { provider, message, content }
      return '<script>ok</script>'
    }

    const middleware = createCallbackMiddleware(oauth2, 'github', fakeGenerateScript)
    let sentBody = null
    await middleware(
      { query: { code: 'code-abc' } },
      { send: body => { sentBody = body } },
      () => {}
    )

    assert.deepEqual(capturedOptions, { code: 'code-abc' })
    assert.deepEqual(scriptArgs, {
      provider: 'github',
      message: 'success',
      content: { token: 'tok-123', provider: 'github' }
    })
    assert.equal(sentBody, '<script>ok</script>')
    assert.equal('content' in globalThis, false)
  })

  it('keeps concurrent and sequential requests isolated (no stale state)', async () => {
    const oauth2 = {
      getToken: async ({ code }) => {
        await new Promise(resolve => setTimeout(resolve, code === 'first' ? 20 : 5))
        return { token: { access_token: `token-for-${code}` } }
      }
    }

    const fakeGenerateScript = (provider, message, content) => JSON.stringify({ provider, message, content })
    const middleware = createCallbackMiddleware(oauth2, 'github', fakeGenerateScript)

    const results = {}
    await Promise.all([
      middleware({ query: { code: 'first' } }, { send: body => { results.first = JSON.parse(body) } }, () => {}),
      middleware({ query: { code: 'second' } }, { send: body => { results.second = JSON.parse(body) } }, () => {})
    ])

    assert.equal(results.first.content.token, 'token-for-first')
    assert.equal(results.second.content.token, 'token-for-second')
    assert.equal('content' in globalThis, false)
  })

  it('forwards redirect_uri for GitHub when REDIRECT_URL is set and extra fields for GitLab', async () => {
    process.env.REDIRECT_URL = 'https://auth.example.com/callback'
    process.env.OAUTH_CLIENT_ID = 'gl-id'
    process.env.OAUTH_CLIENT_SECRET = 'gl-secret'

    const calls = []
    const oauth2 = {
      getToken: async (options) => {
        calls.push(options)
        return { token: { access_token: 'tok-xyz' } }
      }
    }

    const noopScript = () => ''
    await createCallbackMiddleware(oauth2, 'github', noopScript)(
      { query: { code: 'gh-code' } },
      { send: () => {} },
      () => {}
    )
    await createCallbackMiddleware(oauth2, 'gitlab', noopScript)(
      { query: { code: 'gl-code' } },
      { send: () => {} },
      () => {}
    )

    assert.deepEqual(calls[0], {
      code: 'gh-code',
      redirect_uri: 'https://auth.example.com/callback'
    })
    assert.deepEqual(calls[1], {
      code: 'gl-code',
      redirect_uri: 'https://auth.example.com/callback',
      client_id: 'gl-id',
      client_secret: 'gl-secret',
      grant_type: 'authorization_code'
    })
  })

  it('returns structured error payload on missing code without calling getToken', () => {
    let getTokenCalled = false
    const oauth2 = {
      getToken: async () => {
        getTokenCalled = true
        return { token: { access_token: 'never' } }
      }
    }

    let scriptArgs = null
    const fakeGenerateScript = (provider, message, content) => {
      scriptArgs = { provider, message, content }
      return '<script>err</script>'
    }

    const middleware = createCallbackMiddleware(oauth2, 'github', fakeGenerateScript)
    middleware({ query: {} }, { send: () => {} }, () => {})

    assert.equal(getTokenCalled, false)
    assert.equal(scriptArgs.message, 'error')
    assert.match(scriptArgs.content.message, /Missing authorization code/)
  })

  it('serializes Error objects with message and optional payload instead of "{}"', async () => {
    const error = new Error("Bad verification code: can't exchange </script>")
    error.data = { payload: { error: 'bad_verification_code' } }

    const oauth2 = {
      getToken: async () => { throw error }
    }

    let scriptArgs = null
    const fakeGenerateScript = (provider, message, content) => {
      scriptArgs = { provider, message, content }
      return '<script>err</script>'
    }

    const middleware = createCallbackMiddleware(oauth2, 'github', fakeGenerateScript)
    await middleware({ query: { code: 'expired' } }, { send: () => {} }, () => {})

    assert.equal(scriptArgs.message, 'error')
    assert.equal(scriptArgs.content.message, "Bad verification code: can't exchange </script>")
    assert.deepEqual(scriptArgs.content.payload, { error: 'bad_verification_code' })
  })
})
