const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { AuthorizationCode } = require('simple-oauth2')
const createAuthMiddleware = require('../auth.js')

describe('auth middleware', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.REDIRECT_URL
    delete process.env.SCOPES
  })

  afterEach(() => {
    for (const key of ['REDIRECT_URL', 'SCOPES']) {
      if (originalEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = originalEnv[key]
      }
    }
  })

  function createOAuthClient () {
    return new AuthorizationCode({
      client: { id: 'client-id', secret: 'client-secret' },
      auth: {
        tokenHost: 'https://github.com',
        tokenPath: '/login/oauth/access_token',
        authorizePath: '/login/oauth/authorize'
      }
    })
  }

  it('generates a fresh state parameter on every request (no stale state)', () => {
    const middleware = createAuthMiddleware(createOAuthClient())
    const redirects = []
    const res = { redirect: url => redirects.push(url) }

    middleware({}, res, () => {})
    middleware({}, res, () => {})

    assert.equal(redirects.length, 2)
    const firstUrl = new URL(redirects[0])
    const secondUrl = new URL(redirects[1])

    const state1 = firstUrl.searchParams.get('state')
    const state2 = secondUrl.searchParams.get('state')

    assert.equal(typeof state1, 'string')
    assert.equal(state1.length, 32)
    assert.equal(state2.length, 32)
    assert.notEqual(state1, state2)
  })

  it('uses default scope and omits redirect_uri when REDIRECT_URL is unset', () => {
    const middleware = createAuthMiddleware(createOAuthClient())
    let redirectedTo = null
    middleware({}, { redirect: url => { redirectedTo = url } }, () => {})

    const parsed = new URL(redirectedTo)
    assert.equal(parsed.origin + parsed.pathname, 'https://github.com/login/oauth/authorize')
    assert.equal(parsed.searchParams.get('scope'), 'repo,user')
    assert.equal(parsed.searchParams.get('redirect_uri'), null)
    assert.equal(parsed.searchParams.get('redirectURI'), null)
  })

  it('passes snake_case redirect_uri and custom SCOPES when configured', () => {
    process.env.REDIRECT_URL = 'https://auth.example.com/callback'
    process.env.SCOPES = 'api'

    const middleware = createAuthMiddleware(createOAuthClient())
    let redirectedTo = null
    middleware({}, { redirect: url => { redirectedTo = url } }, () => {})

    const parsed = new URL(redirectedTo)
    assert.equal(parsed.searchParams.get('redirect_uri'), 'https://auth.example.com/callback')
    assert.equal(parsed.searchParams.get('redirectURI'), null)
    assert.equal(parsed.searchParams.get('scope'), 'api')
  })
})
