import AuthenticationController from '../Authentication/AuthenticationController.mjs'
import AuthorizationMiddleware from '../Authorization/AuthorizationMiddleware.mjs'
import { RateLimiter } from '../../infrastructure/RateLimiter.mjs'
import RateLimiterMiddleware from '../Security/RateLimiterMiddleware.mjs'
import GitHubSyncController from './GitHubSyncController.mjs'

const rateLimiters = {
  account: new RateLimiter('github-account', {
    points: 60,
    duration: 60,
  }),
  githubSync: new RateLimiter('github-sync', {
    points: 10,
    duration: 60,
  }),
}

export default {
  apply(webRouter) {
    const accountMiddleware = [
      AuthenticationController.requireLogin(),
      RateLimiterMiddleware.rateLimit(rateLimiters.account),
    ]
    webRouter.get(
      '/github-sync/account',
      ...accountMiddleware,
      GitHubSyncController.account,
    )
    webRouter.delete(
      '/github-sync/account',
      ...accountMiddleware,
      GitHubSyncController.disconnect,
    )
    webRouter.post(
      '/github-sync/oauth/start',
      ...accountMiddleware,
      GitHubSyncController.authorize,
    )
    webRouter.get(
      '/github-sync/oauth/callback',
      ...accountMiddleware,
      GitHubSyncController.callback,
    )
    for (const path of [
      '/github-sync/installations',
      '/github-sync/installations/:installationId/repositories',
      '/github-sync/repos/:owner/:repo/branches',
    ]) {
      webRouter.get(path, ...accountMiddleware, GitHubSyncController.options)
    }
    const projectMiddleware = permission => [
      AuthenticationController.requireLogin(),
      permission,
      RateLimiterMiddleware.rateLimit(rateLimiters.githubSync, {
        params: ['Project_id'],
      }),
    ]
    const projectAdminMiddleware = projectMiddleware(
      AuthorizationMiddleware.ensureUserCanAdminProject,
    )
    const projectWriteMiddleware = projectMiddleware(
      AuthorizationMiddleware.ensureUserCanWriteProjectContent,
    )
    const projectReadMiddleware = projectMiddleware(
      AuthorizationMiddleware.ensureUserCanReadProject,
    )

    webRouter.get(
      '/project/:Project_id/github-sync',
      AuthenticationController.requireLogin(),
      AuthorizationMiddleware.ensureUserCanReadProject,
      GitHubSyncController.status,
    )
    webRouter.post(
      '/project/:Project_id/github-sync/status',
      ...projectReadMiddleware,
      GitHubSyncController.gitStatus,
    )
    webRouter.post(
      '/project/:Project_id/github-sync/link',
      ...projectAdminMiddleware,
      GitHubSyncController.link,
    )
    webRouter.delete(
      '/project/:Project_id/github-sync/link',
      ...projectAdminMiddleware,
      GitHubSyncController.unlink,
    )
    webRouter.post(
      '/project/:Project_id/github-sync/pull',
      ...projectWriteMiddleware,
      GitHubSyncController.pull,
    )
    webRouter.post(
      '/project/:Project_id/github-sync/push',
      ...projectWriteMiddleware,
      GitHubSyncController.push,
    )
  },
}
