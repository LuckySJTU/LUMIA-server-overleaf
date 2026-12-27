import Settings from '@overleaf/settings'

export class GitHubSyncError extends Error {
  constructor(message, statusCode = 400, info = {}) {
    super(message)
    this.name = 'GitHubSyncError'
    this.statusCode = statusCode
    this.info = info
  }
}

export function getProxyUrl() {
  const value = (
    Settings.githubSync?.proxyUrl ??
    process.env.GITHUB_SYNC_PROXY_URL ??
    'http://192.168.102.101:7890'
  ).trim()
  if (['', 'none', 'off', 'false', 'direct'].includes(value.toLowerCase())) {
    return null
  }
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new GitHubSyncError('invalid_proxy_url')
  }
  if (
    !['http:', 'https:', 'socks4:', 'socks5:'].includes(parsed.protocol) ||
    !parsed.hostname
  ) {
    throw new GitHubSyncError('invalid_proxy_url')
  }
  return parsed.toString()
}

export function getGitHubApp() {
  const app = Settings.githubSync?.app
  if (!app?.clientId || !app.clientSecret || !app.tokenKey || !app.slug) {
    return null
  }
  const key = Buffer.from(app.tokenKey, 'base64')
  if (key.length !== 32 || !/^[a-zA-Z0-9-]+$/.test(app.slug)) {
    throw new GitHubSyncError('github_app_config_invalid', 503)
  }
  return {
    clientId: app.clientId,
    clientSecret: app.clientSecret,
    key,
    callbackUrl: new URL('/github-sync/oauth/callback', Settings.siteUrl).href,
    installUrl: `https://github.com/apps/${app.slug}/installations/new`,
  }
}
