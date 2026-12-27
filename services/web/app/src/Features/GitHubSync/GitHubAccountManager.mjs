import crypto from 'node:crypto'
import { db, ObjectId } from '../../infrastructure/mongodb.mjs'
import LockManager from '../../infrastructure/LockManager.mjs'
import { getGitHubApp, GitHubSyncError } from './GitHubSyncConfig.mjs'
import * as client from './GitHubAppClient.mjs'

const lock = LockManager.withTimeout(60)
const credentials = db.githubSyncUserCredentials
const oauthTTL = 10 * 60 * 1000

function requireApp() {
  const app = getGitHubApp()
  if (!app) throw new GitHubSyncError('github_app_disabled', 404)
  return app
}

function startAuthorization(session, userId) {
  const app = requireApp()
  const state = crypto.randomBytes(32).toString('base64url')
  const verifier = crypto.randomBytes(32).toString('base64url')
  session.githubSyncOAuth = {
    userId,
    state,
    verifier,
    expiresAt: Date.now() + oauthTTL,
  }
  const url = new URL('https://github.com/login/oauth/authorize')
  url.search = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.callbackUrl,
    state,
    scope: 'offline_access',
    code_challenge: crypto
      .createHash('sha256')
      .update(verifier)
      .digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  return url.href
}

// Bind the encrypted credentials to this app, Overleaf user and GitHub identity.
function context(app, account) {
  return Buffer.from(
    `${app.clientId}:${account._id}:${account.githubId}:${account.login}`,
  )
}

function seal(app, account, value) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', app.key, iv)
  cipher.setAAD(context(app, account))
  const data = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

function open(app, account) {
  try {
    const bytes = Buffer.from(account.encrypted, 'base64')
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      app.key,
      bytes.subarray(0, 12),
    )
    decipher.setAAD(context(app, account))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString(),
    )
  } catch {
    throw new GitHubSyncError('github_reauthorize', 401)
  }
}

async function finishAuthorization(session, userId, { code, state }) {
  const pending = session.githubSyncOAuth
  delete session.githubSyncOAuth
  if (
    !pending ||
    pending.userId !== userId ||
    pending.state !== state ||
    pending.expiresAt <= Date.now() ||
    typeof code !== 'string' ||
    !code
  ) {
    throw new GitHubSyncError('github_auth_failed')
  }
  const app = requireApp()
  const tokens = await client.exchangeToken(app, {
    code,
    redirect_uri: app.callbackUrl,
    code_verifier: pending.verifier,
  })
  const identity = await client.getIdentity(tokens.token)
  const _id = new ObjectId(userId)
  const account = { _id, user_id: _id, clientId: app.clientId, ...identity }
  account.encrypted = seal(app, account, tokens)
  await lock.promises.runWithLock('github-account', userId, async () => {
    await credentials.replaceOne({ _id }, account, { upsert: true })
  })
}

async function getAccount(userId) {
  const app = getGitHubApp()
  if (!app) return null
  const account = await credentials.findOne(
    { _id: new ObjectId(userId), clientId: app.clientId },
    { projection: { login: 1 } },
  )
  return { login: account?.login, installUrl: app.installUrl }
}

async function getCredentials(app, userId) {
  const query = { _id: new ObjectId(userId), clientId: app.clientId }
  const account = await credentials.findOne(query)
  if (!account) return {}
  let tokens = open(app, account)
  // GitHub rotates the refresh token as part of each exchange.
  if (tokens.expiresAt <= Date.now() + 120000) {
    tokens = await client.exchangeToken(app, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
    })
    await credentials.updateOne(query, {
      $set: { encrypted: seal(app, account, tokens) },
    })
  }
  const { login, githubId } = account
  return { token: tokens.token, author: { login, githubId } }
}

async function resolveCredentials(userId, manualToken) {
  if (manualToken) return { token: manualToken }
  const app = getGitHubApp()
  if (!app) return {}
  return lock.promises.runWithLock('github-account', userId, async () =>
    getCredentials(app, userId),
  )
}

async function disconnect(userId) {
  const app = requireApp()
  return lock.promises.runWithLock('github-account', userId, async () => {
    let revoked = true
    try {
      const { token } = await getCredentials(app, userId)
      if (token) await client.revokeToken(app, token)
    } catch (error) {
      if (!(error instanceof GitHubSyncError)) throw error
      // A network outage or an expired grant must not prevent local removal.
      revoked = false
    }
    await credentials.deleteOne({ _id: new ObjectId(userId) })
    return { revoked }
  })
}

async function listOptions(userId, options) {
  const { token } = await resolveCredentials(userId)
  if (!token) throw new GitHubSyncError('github_reauthorize', 401)
  return client.listOptions(token, options)
}

export default {
  startAuthorization,
  finishAuthorization,
  getAccount,
  resolveCredentials,
  disconnect,
  listOptions,
}
