// @vitest-environment node
import { beforeAll, beforeEach, afterEach, it, expect, vi } from 'vitest'
import { randomBytes, createHash } from 'node:crypto'
import { ObjectId } from 'mongodb'
import Settings from '@overleaf/settings'

const app = {
  slug: 'lumia-sync',
  clientId: 'test-client',
  clientSecret: 'test-secret',
  tokenKey: randomBytes(32).toString('base64'),
}
const alice = new ObjectId().toString()
const bob = new ObjectId().toString()
const projectId = new ObjectId().toString()
const source = '../../../services/web/app/src/'
const feature = source + 'Features/GitHubSync/'
const data = new Map()
const http = vi.fn()
const project = {
  getState: async () => ({ linked: true, target: 'repo#main' }),
  compareWithGitHub: vi.fn(),
  pullFromGitHub: vi.fn(),
  pushToGitHub: vi.fn(),
}
const originalSettings = {
  githubSync: Settings.githubSync,
  siteUrl: Settings.siteUrl,
}
let account, controller, router

beforeAll(async () => {
  const collection = {
    async findOne({ _id, clientId }) {
      const record = data.get(String(_id))
      return record?.clientId === clientId ? record : null
    },
    async replaceOne({ _id }, value) {
      data.set(String(_id), value)
    },
    async updateOne({ _id }, { $set }) {
      Object.assign(data.get(String(_id)), $set)
    },
    async deleteOne({ _id }) {
      data.delete(String(_id))
    },
  }
  vi.doMock(source + 'infrastructure/mongodb.mjs', () => ({
    db: { githubSyncUserCredentials: collection },
    ObjectId,
  }))
  vi.doMock('node-fetch', () => ({ default: http }))
  const locks = new Map()
  const runWithLock = (name, id, fn) => {
    const key = name + id
    const next = (locks.get(key) || Promise.resolve()).then(fn)
    locks.set(
      key,
      next.catch(() => {}),
    )
    return next
  }
  vi.doMock(source + 'infrastructure/LockManager.mjs', () => ({
    default: { withTimeout: () => ({ promises: { runWithLock } }) },
  }))
  vi.doMock(feature + 'GitHubSyncManager.mjs', () => ({ default: project }))
  vi.doMock(source + 'Features/TokenAccess/TokenAccessHandler.mjs', () => ({
    default: { getRequestToken: () => null },
  }))
  vi.doMock(source + 'Features/Authorization/AuthorizationManager.mjs', () => ({
    default: {
      promises: {
        canUserAdminProject: async id => id === alice,
        canUserWriteProjectContent: async () => true,
      },
    },
  }))
  vi.doMock(
    source + 'Features/Authentication/AuthenticationController.mjs',
    () => ({
      default: { requireLogin: () => 'login' },
    }),
  )
  vi.doMock(
    source + 'Features/Authorization/AuthorizationMiddleware.mjs',
    () => ({
      default: {
        ensureUserCanAdminProject: 'admin',
        ensureUserCanWriteProjectContent: 'write',
        ensureUserCanReadProject: 'read',
      },
    }),
  )
  vi.doMock(source + 'infrastructure/RateLimiter.mjs', () => ({
    RateLimiter: class {},
  }))
  vi.doMock(source + 'Features/Security/RateLimiterMiddleware.mjs', () => ({
    default: { rateLimit: () => 'limited' },
  }))
  account = (await import(feature + 'GitHubAccountManager.mjs')).default
  controller = (await import(feature + 'GitHubSyncController.mjs')).default
  router = (await import(feature + 'GitHubSyncRouter.mjs')).default
})

beforeEach(() => {
  vi.resetAllMocks()
  data.clear()
  Settings.githubSync = { proxyUrl: 'none', app }
  Settings.siteUrl = 'https://overleaf.example.com:12346'
})

afterEach(() => {
  vi.useRealTimers()
  Object.assign(Settings, originalSettings)
})

function tokens(login) {
  return {
    access_token: login + '-token',
    refresh_token: login + '-refresh',
    expires_in: 28800,
  }
}

async function bind(userId = alice, login = 'alice', id = 23) {
  const session = {}
  const url = new URL(account.startAuthorization(session, userId))
  http
    .mockResolvedValueOnce(Response.json(tokens(login)))
    .mockResolvedValueOnce(
      Response.json({ id, login, email: 'private@example.invalid' }),
    )
  await account.finishAuthorization(session, userId, {
    code: 'one-use-code',
    state: url.searchParams.get('state'),
  })
  return url
}

async function call(name, user, body, query = {}, params = {}, session = {}) {
  const req = {
    session: Object.assign(session, { user: { _id: user } }),
    params: { Project_id: projectId, ...params },
    get: () => undefined,
    body,
    query,
  }
  const res = {
    set: vi.fn(),
    status(code) {
      this.code = code
      return this
    },
    json(result) {
      this.result = result
    },
    redirect(url) {
      this.redirected = url
    },
  }
  await controller[name](req, res, error => {
    throw error
  })
  return res
}

it('completes the OAuth callback only in the initiating session and redirects without secrets', async () => {
  const session = {}
  const start = await call('authorize', alice, {}, {}, {}, session)
  const url = new URL(start.result.url)
  expect(url.origin).toBe('https://github.com')
  expect(url.searchParams.get('client_id')).toBe(app.clientId)
  const query = { state: url.searchParams.get('state'), code: 'from-github' }
  const wrongSession = await call('callback', alice, {}, query)
  expect(wrongSession.redirected).toBe(
    '/user/settings?github=failed#github-sync',
  )
  expect(http).not.toHaveBeenCalled()
  http
    .mockResolvedValueOnce(Response.json(tokens('alice')))
    .mockResolvedValueOnce(Response.json({ id: 23, login: 'alice' }))
  const result = await call('callback', alice, {}, query, {}, session)
  expect(result.redirected).toBe('/user/settings?github=connected#github-sync')
  expect(result.set).toHaveBeenCalledWith('Cache-Control', 'no-store')
  expect(session.githubSyncOAuth).toBeUndefined()
  expect((await call('account', alice)).result.login).toBe('alice')
})

it('uses PKCE and the canonical site URL; keeps credentials off the public state', async () => {
  Settings.githubSync.proxyUrl = 'http://localhost:8888'
  const url = await bind()
  const [endpoint, request] = http.mock.calls[0]
  const body = JSON.parse(request.body)
  expect(endpoint).toBe('https://github.com/login/oauth/access_token')
  expect(request.agent.proxy.hostname).toBe('localhost')
  expect(body.redirect_uri).toBe(
    'https://overleaf.example.com:12346/github-sync/oauth/callback',
  )
  expect(url.searchParams.get('redirect_uri')).toBe(body.redirect_uri)
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  expect(url.searchParams.get('code_challenge')).toBe(
    createHash('sha256').update(body.code_verifier).digest('base64url'),
  )
  expect(url.href).not.toContain(app.clientSecret)
  expect(JSON.stringify(data.get(alice))).not.toMatch(
    /alice-token|alice-refresh|private@/,
  )
  expect((await call('status', alice)).result).toEqual({
    canManage: true,
    canWrite: true,
    linked: true,
    target: 'repo#main',
    account: {
      login: 'alice',
      installUrl: 'https://github.com/apps/lumia-sync/installations/new',
    },
  })
  expect((await call('status', bob)).result).toMatchObject({
    canManage: false,
    canWrite: true,
  })
  expect((await account.getAccount(bob)).login).toBeUndefined()
})

it.each(['wrong state', 'different user', 'expired', 'cancelled'])(
  'rejects %s without exchanging a code or allowing replay',
  async reason => {
    const session = {}
    account.startAuthorization(session, alice)
    const { state } = session.githubSyncOAuth
    if (reason === 'expired') session.githubSyncOAuth.expiresAt = 0
    await expect(
      account.finishAuthorization(
        session,
        reason === 'different user' ? bob : alice,
        {
          code: reason === 'cancelled' ? undefined : 'code',
          state: reason === 'wrong state' ? 'bad' : state,
        },
      ),
    ).rejects.toThrow('github_auth_failed')
    await expect(
      account.finishAuthorization(session, alice, { code: 'code', state }),
    ).rejects.toThrow()
    expect(http).not.toHaveBeenCalled()
  },
)

it('uses the current session on every comparison, pull and push, never the owner', async () => {
  await bind()
  await call('pull', bob, { userId: alice })
  expect(project.pullFromGitHub).toHaveBeenCalledWith(
    expect.objectContaining({ userId: bob }),
  )
  expect(project.pullFromGitHub.mock.calls[0][0].token).toBeUndefined()
  await bind(bob, 'bob', 42)
  await call('gitStatus', bob, {})
  await call('pull', bob, {})
  await call('push', bob, { userId: alice, author: { login: 'alice' } })
  for (const operation of [
    project.compareWithGitHub,
    project.pullFromGitHub,
    project.pushToGitHub,
  ]) {
    expect(operation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        userId: bob,
        token: 'bob-token',
        author: { login: 'bob', githubId: 42 },
      }),
    )
  }
  expect((await call('push', alice, { target: 'other#changed' })).code).toBe(
    409,
  )
  expect(project.pushToGitHub).toHaveBeenCalledTimes(1)
  expect(await account.resolveCredentials(alice, 'manual')).toEqual({
    token: 'manual',
  })
  expect((await account.resolveCredentials(alice)).token).toBe('alice-token')
})

it('refreshes an expired token once for parallel requests and persists the rotated token', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await bind()
  vi.advanceTimersByTime(8 * 3600 * 1000)
  http.mockResolvedValueOnce(Response.json(tokens('rotated')))
  const pair = await Promise.all([
    account.resolveCredentials(alice),
    account.resolveCredentials(alice),
  ])
  expect(pair.map(value => value.token)).toEqual([
    'rotated-token',
    'rotated-token',
  ])
  expect(http).toHaveBeenCalledTimes(3)
  expect(JSON.parse(http.mock.calls[2][1].body)).toMatchObject({
    grant_type: 'refresh_token',
    refresh_token: 'alice-refresh',
  })
  vi.advanceTimersByTime(8 * 3600 * 1000)
  http.mockResolvedValueOnce(Response.json({ error: 'bad_refresh_token' }))
  expect(await call('push', alice, {})).toMatchObject({
    code: 401,
    result: { error: 'github_reauthorize' },
  })
  expect(JSON.parse(http.mock.calls[3][1].body).refresh_token).toBe(
    'rotated-refresh',
  )
  expect(project.pushToGitHub).not.toHaveBeenCalled()
})

it('does not accept encrypted credentials copied between users', async () => {
  await bind()
  data.set(bob, { ...data.get(alice), _id: new ObjectId(bob) })
  await expect(account.resolveCredentials(bob)).rejects.toThrow(
    'github_reauthorize',
  )
})

it('lists only authenticated installation and repository details and reports denial', async () => {
  await bind()
  http
    .mockResolvedValueOnce(
      Response.json({ installations: [{ id: 7, account: { login: 'team' } }] }),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          repositories: [
            {
              full_name: 'team/paper',
              default_branch: 'v2',
              secrets: 'unused',
            },
          ],
        },
        { headers: { link: '<next>; rel="next"' } },
      ),
    )
    .mockResolvedValueOnce(Response.json([{ name: 'main' }]))
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
  expect((await call('options', alice)).result.items).toEqual([
    { id: 7, name: 'team' },
  ])
  expect(
    (await call('options', alice, {}, { page: '2' }, { installationId: '7' }))
      .result,
  ).toEqual({
    items: [{ name: 'team/paper', defaultBranch: 'v2' }],
    more: true,
  })
  expect(http.mock.calls[3][0]).toBe(
    'https://api.github.com/user/installations/7/repositories?per_page=100&page=2',
  )
  expect(http.mock.calls[3][1].headers.Authorization).toBe('Bearer alice-token')
  expect(
    (await call('options', alice, {}, {}, { owner: 'team', repo: 'paper' }))
      .result.items,
  ).toEqual([{ name: 'main' }])
  expect((await call('options', alice)).code).toBe(403)
  expect((await call('options', bob)).code).toBe(401)
})

it.each([true, false])(
  'always removes the local token on disconnect (GitHub reachable: %s)',
  async online => {
    await bind()
    if (online) http.mockResolvedValueOnce(new Response(null, { status: 204 }))
    else http.mockRejectedValueOnce(new Error('offline'))
    expect(await account.disconnect(alice)).toEqual({ revoked: online })
    expect(http.mock.calls[2][1].method).toBe('DELETE')
    expect(data.size).toBe(0)
    expect(await account.resolveCredentials(alice)).toEqual({})
  },
)

it('keeps manual and anonymous access when no GitHub App was configured', async () => {
  Settings.githubSync = {}
  expect(await account.getAccount(alice)).toBeNull()
  expect(await account.resolveCredentials(alice)).toEqual({})
  expect(await account.resolveCredentials(alice, 'manual')).toEqual({
    token: 'manual',
  })
  expect((await call('authorize', alice)).code).toBe(404)
})

it('limits repository changes to admins and requires write access for both sync directions', () => {
  const web = { get: vi.fn(), post: vi.fn(), delete: vi.fn() }
  router.apply(web)
  const roles = (method, path) =>
    web[method].mock.calls.find(([url]) => url.endsWith(path)).slice(1, 3)
  expect(roles('post', '/link')).toEqual(['login', 'admin'])
  expect(roles('delete', '/link')).toEqual(['login', 'admin'])
  expect(roles('post', '/status')).toEqual(['login', 'read'])
  for (const path of ['/push', '/pull'])
    expect(roles('post', path)).toEqual(['login', 'write'])
  for (const method of Object.values(web)) {
    for (const [, guard] of method.mock.calls) expect(guard).toBe('login')
  }
})
