/**
 * @param {'pull' | 'push'} action
 * @param {import('./github-sync-panel').GitHubSyncStatusResult} comparison
 * @param {boolean} force
 */
export function syncConfirmationMessage(action, comparison, force = false) {
  const hasLocalChanges =
    comparison.syncStatus === 'local_changes' ||
    comparison.syncStatus === 'diverged' ||
    Boolean(comparison.localChanges?.length) ||
    comparison.localChangesTruncated === true
  const hasRemoteChanges =
    comparison.syncStatus === 'remote_changes' ||
    comparison.syncStatus === 'diverged' ||
    Boolean(comparison.remoteChanges?.length) ||
    comparison.remoteChangesTruncated === true ||
    (comparison.remoteCommit &&
      comparison.remoteCommit !== comparison.lastSyncedCommit)

  if (action === 'pull' && hasLocalChanges) {
    return '本地项目有尚未推送到 GitHub 的修改。拉取会用 GitHub 版本替换当前项目，未推送的本地修改可能丢失。确认继续拉取吗？'
  }
  if (action === 'push' && hasRemoteChanges) {
    return force
      ? 'GitHub 远端有尚未拉取到本地的更新。当前已勾选“强制推送”，继续会用本地项目内容覆盖远端文件，远端更新可能丢失。确认继续推送吗？'
      : 'GitHub 远端有尚未拉取到本地的更新。推送可能覆盖远端文件，建议先取消并拉取。当前未勾选“强制推送”，确认不会自动启用强制推送。确认继续尝试推送吗？'
  }
  return null
}

/**
 * @param {{
 *   action: 'pull' | 'push',
 *   force?: boolean,
 *   getStatus: () => Promise<import('./github-sync-panel').GitHubSyncStatusResult>,
 *   confirm: (message: string) => boolean,
 * }} options
 */
export async function confirmGitHubSync({
  action,
  force = false,
  getStatus,
  confirm,
}) {
  let comparison
  try {
    comparison = await getStatus()
  } catch (error) {
    // A first push can create a branch that does not exist on GitHub yet.
    if (action === 'push' && error.data?.error === 'remote_branch_not_found') {
      return { confirmed: true, comparison: null }
    }
    throw error
  }
  const message = syncConfirmationMessage(action, comparison, force)
  return { confirmed: message === null || confirm(message), comparison }
}
