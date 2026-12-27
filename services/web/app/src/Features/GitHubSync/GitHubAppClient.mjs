import fetch from 'node-fetch'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { getProxyUrl, GitHubSyncError } from './GitHubSyncConfig.mjs'

const API = 'https://api.github.com'

async function request(url, { method = 'GET', authorization, body } = {}) {
  const proxy = getProxyUrl()
  if (proxy && !/^https?:/.test(proxy)) {
    throw new GitHubSyncError('invalid_proxy_url')
  }
  try {
    const response = await fetch(url, {
      method,
      agent: proxy ? new HttpsProxyAgent(proxy) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LUMIA-Overleaf',
        ...(authorization && { Authorization: authorization }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    })
    if (response.status === 204) return
    if (response.status === 401) {
      throw new GitHubSyncError('github_reauthorize', 401)
    }
    if (
      response.status === 429 ||
      (response.headers.get('x-ratelimit-remaining') === '0' && !response.ok)
    ) {
      throw new GitHubSyncError('github_rate_limit', 429)
    }
    if ([403, 404].includes(response.status)) {
      throw new GitHubSyncError('github_access_denied', 403)
    }
    if (!response.ok) throw new GitHubSyncError('github_unavailable', 502)
    return {
      data: await response.json(),
      more: Boolean(response.headers.get('link')?.includes('rel="next"')),
    }
  } catch (error) {
    // Transport errors can include request metadata. Never propagate credentials.
    if (error instanceof GitHubSyncError) throw error
    throw new GitHubSyncError('github_unavailable', 502)
  }
}

export async function exchangeToken(app, params) {
  const { data } = await request(
    'https://github.com/login/oauth/access_token',
    {
      method: 'POST',
      body: {
        client_id: app.clientId,
        client_secret: app.clientSecret,
        ...params,
      },
    },
  )
  if (!data.access_token || !data.refresh_token || !(data.expires_in > 0)) {
    throw new GitHubSyncError('github_reauthorize', 401)
  }
  return {
    token: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  }
}

export async function revokeToken(app, token) {
  const basic = Buffer.from(`${app.clientId}:${app.clientSecret}`).toString(
    'base64',
  )
  await request(`${API}/applications/${app.clientId}/token`, {
    method: 'DELETE',
    authorization: `Basic ${basic}`,
    body: { access_token: token },
  })
}

export async function getIdentity(token) {
  const { data } = await request(`${API}/user`, {
    authorization: `Bearer ${token}`,
  })
  if (!Number.isSafeInteger(data.id) || !/^[\w-]+$/.test(data.login || '')) {
    throw new GitHubSyncError('github_reauthorize', 401)
  }
  return { githubId: data.id, login: data.login }
}

export async function listOptions(
  token,
  { installationId, owner, repo, page },
) {
  let path = '/user/installations'
  if (installationId) path += `/${installationId}/repositories`
  if (owner) path = `/repos/${owner}/${repo}/branches`
  const { data, more } = await request(
    `${API}${path}?per_page=100&page=${page}`,
    {
      authorization: `Bearer ${token}`,
    },
  )
  let items
  if (owner) {
    items = data.map(branch => ({ name: branch.name }))
  } else if (installationId) {
    items = data.repositories.map(repository => ({
      name: repository.full_name,
      defaultBranch: repository.default_branch,
    }))
  } else {
    items = data.installations.map(installation => ({
      name: installation.account.login,
      id: installation.id,
    }))
  }
  return { items, more }
}
