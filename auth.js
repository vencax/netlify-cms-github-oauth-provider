const randomstring = require('randomstring')

module.exports = (oauth2) => {
  return (req, res, next) => {
    // Generate a fresh authorization URI and state per request
    const options = {
      scope: process.env.SCOPES || 'repo,user',
      state: randomstring.generate(32)
    }

    if (process.env.REDIRECT_URL) {
      options.redirect_uri = process.env.REDIRECT_URL
    }

    const authorizationUri = oauth2.authorizeURL(options)
    res.redirect(authorizationUri)
  }
}
