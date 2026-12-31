const LABEL_PATTERN = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/
const TLD_PATTERN = /^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/
const PORT_PATTERN = /^\d{1,5}$/

function isValidOriginEntry (entry) {
  if (!entry || typeof entry !== 'string') {
    return false
  }

  const colonIndex = entry.indexOf(':')
  let host = entry
  if (colonIndex !== -1) {
    if (entry.indexOf(':', colonIndex + 1) !== -1) {
      return false
    }
    host = entry.slice(0, colonIndex)
    const portStr = entry.slice(colonIndex + 1)
    if (!PORT_PATTERN.test(portStr)) {
      return false
    }
    const port = Number(portStr)
    if (port < 1 || port > 65535) {
      return false
    }
  }

  if (host === 'localhost' || host === '127.0.0.1') {
    return true
  }

  const labels = host.split('.')
  if (labels.length < 2) {
    return false
  }

  const tld = labels[labels.length - 1]
  const registrableLabel = labels[labels.length - 2]

  if (!TLD_PATTERN.test(tld) || !LABEL_PATTERN.test(registrableLabel)) {
    return false
  }

  for (let i = 0; i < labels.length - 2; i++) {
    const label = labels[i]
    if (label !== '*' && !LABEL_PATTERN.test(label)) {
      return false
    }
  }

  return true
}

function parseOrigins (rawOrigins) {
  if (!rawOrigins || typeof rawOrigins !== 'string') {
    throw new Error(
      'process.env.ORIGINS MUST be a comma-separated list of allowed origins (e.g. "www.example.com,*.example.org").'
    )
  }

  const entries = rawOrigins.split(',').map(part => part.trim().toLowerCase())
  if (entries.length === 0 || entries.some(entry => !isValidOriginEntry(entry))) {
    throw new Error(
      'process.env.ORIGINS MUST be a comma-separated list of valid origins (e.g. "www.example.com,*.example.org,localhost:8080").'
    )
  }

  return entries
}

function normalizeOrigin (origin) {
  if (typeof origin !== 'string') {
    return ''
  }
  return origin.replace(/^https?:\/\//i, '').toLowerCase()
}

function originMatches (allowedOrigins, rawOrigin) {
  const normalized = normalizeOrigin(rawOrigin)
  if (!normalized) {
    return false
  }

  for (let i = 0; i < allowedOrigins.length; i++) {
    const pattern = allowedOrigins[i]
    if (pattern.indexOf('*') >= 0) {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      const regex = new RegExp('^' + escaped.replace(/\*/g, '[a-z0-9_-]+') + '$')
      if (regex.test(normalized)) {
        return true
      }
    } else if (pattern === normalized) {
      return true
    }
  }
  return false
}

function serializeForScript (value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

const defaultOrigins = parseOrigins(process.env.ORIGINS)

function generateScript (oauthProvider, message, content, origins = defaultOrigins) {
  const authorizingMessage = `authorizing:${oauthProvider}`
  const authPayload = `authorization:${oauthProvider}:${message}:${JSON.stringify(content)}`

  return `<!doctype html>
<html>
<body>
<script>
(function() {
  var allowedOrigins = ${serializeForScript(origins)};
  var authorizingMessage = ${serializeForScript(authorizingMessage)};
  var authPayload = ${serializeForScript(authPayload)};

  function contains(arr, elem) {
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].indexOf('*') >= 0) {
        var escaped = arr[i].replace(/[.+?^\${}()|[\\]\\\\]/g, '\\\\$&');
        var regex = new RegExp('^' + escaped.replace(/\\*/g, '[a-z0-9_-]+') + '$');
        if (regex.test(elem)) {
          return true;
        }
      } else if (arr[i] === elem) {
        return true;
      }
    }
    return false;
  }

  if (!window.opener) {
    console.error('Authentication popup has no window.opener reference.');
    if (document.body) {
      document.body.textContent = 'Authentication failed: unable to communicate with the opener window.';
    }
    return;
  }

  function receiveMessage(e) {
    console.log("receiveMessage %o", e);
    var normalizedOrigin = (e.origin || '').replace(/^https?:\\/\\//i, '').toLowerCase();
    if (!contains(allowedOrigins, normalizedOrigin)) {
      console.log('Invalid origin: %s', e.origin);
      return;
    }
    window.removeEventListener("message", receiveMessage, false);
    // send message to main window with the app
    window.opener.postMessage(authPayload, e.origin);
  }

  window.addEventListener("message", receiveMessage, false);
  // Start handshake with parent
  console.log("Sending message: %o", ${serializeForScript(oauthProvider)});
  window.opener.postMessage(authorizingMessage, "*");
})()
</script>
</body>
</html>`
}

generateScript.isValidOriginEntry = isValidOriginEntry
generateScript.parseOrigins = parseOrigins
generateScript.originMatches = originMatches
generateScript.serializeForScript = serializeForScript

module.exports = generateScript
