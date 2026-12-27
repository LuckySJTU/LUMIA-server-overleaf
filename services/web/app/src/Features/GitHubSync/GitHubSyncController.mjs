import { expressify } from '@overleaf/promise-utils'
import SessionManager from '../Authentication/SessionManager.mjs'
import AuthorizationManager from '../Authorization/AuthorizationManager.mjs'
import TokenAccessHandler from '../TokenAccess/TokenAccessHandler.mjs'
import LockManager from '../../infrastructure/LockManager.mjs'
import GitHubSyncManager from './GitHubSyncManager.mjs'
import GitHubAccountManager from './GitHubAccountManager.mjs'
import { GitHubSyncError } from './GitHubSyncConfig.mjs'
import { z, zz, parseReq } from '../../infrastructure/Validation.mjs'

const projectLock = LockManager.withTimeout(600)

function currentUser(req) {
  return SessionManager.getLoggedInUserId(req.session).toString()
}

async function account(req, res) {
  res.json(await GitHubAccountManager.getAccount(currentUser(req)))
}

async function authorize(req, res) {
  res.json({
    url: GitHubAccountManager.startAuthorization(req.session, currentUser(req)),
  })
}

async function callback(req, res) {
  res.set('Referrer-Policy', 'no-referrer')
  try {
    await GitHubAccountManager.finishAuthorization(
      req.session,
      currentUser(req),
      req.query,
    )
    res.redirect('/user/settings?github=connected#github-sync')
  } catch (error) {
    if (!(error instanceof GitHubSyncError)) throw error
    res.redirect('/user/settings?github=failed#github-sync')
  }
}

async function disconnect(req, res) {
  delete req.session.githubSyncOAuth
  res.json(await GitHubAccountManager.disconnect(currentUser(req)))
}

const optionsSchema = z.object({
  params: z.object({
    installationId: z.string().regex(/^\d+$/).optional(),
    owner: z
      .string()
      .regex(/^[\w-]+$/)
      .optional(),
    repo: z
      .string()
      .regex(/^(?!\.{1,2}$)[\w.-]+$/)
      .optional(),
  }),
  query: z.object({ page: z.coerce.number().int().positive().default(1) }),
})

async function options(req, res) {
  const { params, query } = parseReq(req, optionsSchema)
  res.json(
    await GitHubAccountManager.listOptions(currentUser(req), {
      ...params,
      ...query,
    }),
  )
}

const projectParamSchema = z.object({
  params: z.object({
    Project_id: zz.objectId(),
  }),
})

const linkSchema = z.object({
  params: z.object({
    Project_id: zz.objectId(),
  }),
  body: z.object({
    remoteUrl: z.string(),
    branch: z.string().optional(),
  }),
})

const syncBody = z.object({
  token: z.string().optional(),
  githubToken: z.string().optional(),
  target: z.string().optional(),
})

const pullSchema = projectParamSchema.extend({ body: syncBody.optional() })

const pushSchema = projectParamSchema.extend({
  body: syncBody
    .extend({
      commitMessage: z.string().optional(),
      force: z.boolean().optional(),
    })
    .optional(),
})

async function status(req, res) {
  const { params } = parseReq(req, projectParamSchema)
  const projectId = params.Project_id
  const userId = currentUser(req)
  const token = TokenAccessHandler.getRequestToken(req, projectId)
  const [state, account, canManage, canWrite] = await Promise.all([
    GitHubSyncManager.getState(projectId),
    GitHubAccountManager.getAccount(userId),
    AuthorizationManager.promises.canUserAdminProject(userId, projectId, token),
    AuthorizationManager.promises.canUserWriteProjectContent(
      userId,
      projectId,
      token,
    ),
  ])
  res.json({ ...state, account, canManage, canWrite })
}

// A project has a single working tree, but never a shared credential.
function sync(schema, operation) {
  return async (req, res) => {
    const { params, body = {} } = parseReq(req, schema)
    const projectId = params.Project_id
    const userId = currentUser(req)
    const result = await projectLock.promises.runWithLock(
      'github-project',
      projectId,
      async () => {
        if (
          body.target &&
          (await GitHubSyncManager.getState(projectId)).target !== body.target
        ) {
          throw new GitHubSyncError('github_target_changed', 409)
        }
        const credentials = await GitHubAccountManager.resolveCredentials(
          userId,
          getToken(req, body),
        )
        return operation({
          projectId,
          userId,
          ...credentials,
          commitMessage: body.commitMessage,
          force: body.force === true,
        })
      },
    )
    res.json(result)
  }
}

async function link(req, res) {
  const { params, body } = parseReq(req, linkSchema)
  await projectLock.promises.runWithLock(
    'github-project',
    params.Project_id,
    async () =>
      GitHubSyncManager.linkProject({
        projectId: params.Project_id,
        ownerId: currentUser(req),
        remoteUrl: body.remoteUrl,
        branch: body.branch,
      }),
  )
  await status(req, res)
}

async function unlink(req, res) {
  const { params } = parseReq(req, projectParamSchema)
  await projectLock.promises.runWithLock(
    'github-project',
    params.Project_id,
    async () => GitHubSyncManager.unlinkProject(params.Project_id),
  )
  res.sendStatus(204)
}

function getToken(req, body) {
  return (
    body.token ||
    body.githubToken ||
    req.get('x-github-token') ||
    req.get('x-overleaf-github-token')
  )
}

function handleGithubSyncError(handler) {
  return expressify(async function (req, res) {
    res.set('Cache-Control', 'no-store')
    try {
      await handler(req, res)
    } catch (error) {
      if (error instanceof GitHubSyncError) {
        return res.status(error.statusCode).json({
          error: error.message,
          ...error.info,
        })
      }
      throw error
    }
  })
}

export default {
  account: handleGithubSyncError(account),
  authorize: handleGithubSyncError(authorize),
  callback: handleGithubSyncError(callback),
  disconnect: handleGithubSyncError(disconnect),
  options: handleGithubSyncError(options),
  status: handleGithubSyncError(status),
  gitStatus: handleGithubSyncError(
    sync(pullSchema, GitHubSyncManager.compareWithGitHub),
  ),
  link: handleGithubSyncError(link),
  unlink: handleGithubSyncError(unlink),
  pull: handleGithubSyncError(
    sync(pullSchema, GitHubSyncManager.pullFromGitHub),
  ),
  push: handleGithubSyncError(sync(pushSchema, GitHubSyncManager.pushToGitHub)),
}
