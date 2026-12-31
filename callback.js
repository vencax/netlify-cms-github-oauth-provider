const defaultGenerateScript = require('./login_script.js')

function serializeError (error) {
  if (!error) {
    return { message: 'Unknown authentication error' }
  }
  const serialized = {
    message: error.message || String(error)
  }
  if (error.data && error.data.payload) {
    serialized.payload = error.data.payload
  }
  return serialized
}

module.exports = (oauth2, oauthProvider, generateScript = defaultGenerateScript) => {
  function callbackMiddleWare (req, res, next) {
    const code = req.query && req.query.code
    if (!code) {
      const script = generateScript(
        oauthProvider,
        'error',
        { message: 'Missing authorization code' }
      )
      return res.send(script)
    }

    const options = {
      code: code
    }

    if (process.env.REDIRECT_URL) {
      options.redirect_uri = process.env.REDIRECT_URL
    }

    if (oauthProvider === 'gitlab') {
      options.client_id = process.env.OAUTH_CLIENT_ID
      options.client_secret = process.env.OAUTH_CLIENT_SECRET
      options.grant_type = 'authorization_code'
    }

    return oauth2.getToken(options)
      .then(result => {
        const accessToken = result && result.token && result.token.access_token
        if (!accessToken) {
          throw new Error('Access token missing in OAuth provider response')
        }
        const content = {
          token: accessToken,
          provider: oauthProvider
        }
        return { message: 'success', content }
      })
      .catch(error => {
        console.error('Access Token Error', error.message)
        return { message: 'error', content: serializeError(error) }
      })
      .then(result => {
        const script = generateScript(oauthProvider, result.message, result.content)
        return res.send(script)
      })
  }
  return callbackMiddleWare
}
