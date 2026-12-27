import { useCallback, useEffect, useRef, useState } from 'react'
import { deleteJSON, getJSON, postJSON } from '@/infrastructure/fetch-json'
import type { FetchError } from '@/infrastructure/fetch-json'
import { useProjectContext } from '@/shared/context/project-context'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import OLButton from '@/shared/components/ol/ol-button'
import MaterialIcon from '@/shared/components/material-icon'
import useAbortController from '@/shared/hooks/use-abort-controller'
import { signalWithTimeout } from '@/utils/abort-signal'
import { confirmGitHubSync } from './github-sync-confirmation.mjs'
import { getGitHubAccount, type GitHubAccount } from './github-account'
import GitHubTargetFields from './github-target-fields'

type GitHubSyncState = {
  linked: boolean
  target?: string
  canManage?: boolean
  canWrite?: boolean
  account?: GitHubAccount | null
  remoteUrl?: string
  branch?: string
  lastSyncedCommit?: string
  lastSyncedAt?: string
}

type GitHubSyncResult = {
  status?: string
  commit?: string
  changes?: GitHubSyncChange[]
  changesTruncated?: boolean
  reloadRequired?: boolean
}

export type GitHubSyncStatusResult = {
  syncStatus: 'clean' | 'local_changes' | 'remote_changes' | 'diverged'
  branch?: string
  lastSyncedCommit?: string
  lastSyncedAt?: string
  localBaseCommit?: string
  remoteCommit?: string
  localChanges?: GitHubSyncChange[]
  localChangesTruncated?: boolean
  remoteChanges?: GitHubSyncChange[]
  remoteChangesTruncated?: boolean
}

type GitHubSyncChangeScope = 'local' | 'remote'

type GitHubSyncChange = {
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'changed'
  path: string
  oldPath?: string
  scope?: GitHubSyncChangeScope
}

type ActionFeedback = {
  message: string
  changes?: GitHubSyncChange[]
  changesTruncated?: boolean
  changeTitle?: string
  reloadAfterMs?: number
}

const DEFAULT_BRANCH = 'main'
const SAVE_BEFORE_SYNC_TIMEOUT_MS = 15000

const ERROR_MESSAGES: Record<string, string> = {
  github_sync_not_linked: '请先绑定 GitHub 仓库。',
  github_token_required: '请先连接 GitHub 账号或输入 Token。',
  github_app_config_invalid: '服务器 GitHub App 配置无效，请联系管理员。',
  github_access_denied:
    '无法访问仓库，请检查当前账号的仓库权限和 GitHub App 授权。',
  github_reauthorize: 'GitHub 授权已失效，请在账号设置中重新授权。',
  github_target_changed: '项目的仓库或分支已变更，请重新打开集成面板。',
  github_push_rejected: 'GitHub 拒绝了推送，请检查分支保护规则或远端更新。',
  github_git_failed: 'Git 同步失败，请检查仓库地址、分支和网络。',
  github_unavailable: '暂时无法连接 GitHub，请稍后重试。',
  github_rate_limit: 'GitHub 请求次数已达上限，请稍后重试。',
  invalid_branch: '分支名无效。',
  invalid_github_remote_url: '请输入有效的 GitHub 仓库地址。',
  invalid_proxy_url: '服务器 GitHub 代理配置无效，请联系管理员。',
  local_changes_not_saved: '本地修改仍在保存中，请稍后再同步。',
  remote_branch_not_found: 'GitHub 远端分支不存在，请检查绑定分支或先推送。',
  remote_has_new_commits:
    'GitHub 上有新的提交。请先拉取，或者勾选强制推送后再试。',
}

export default function GitHubSyncPanel() {
  const { projectId } = useProjectContext()
  const { openDocs } = useEditorManagerContext()
  const { signal } = useAbortController()
  const [state, setState] = useState<GitHubSyncState>({ linked: false })
  const [remoteUrl, setRemoteUrl] = useState('')
  const [branch, setBranch] = useState(DEFAULT_BRANCH)
  const [token, setToken] = useState('')
  const [manual, setManual] = useState(false)
  const [pickerVersion, setPickerVersion] = useState(0)
  const refreshPickerOnFocus = useRef(false)
  const [force, setForce] = useState(false)
  const [loadingAction, setLoadingAction] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [changeTitle, setChangeTitle] = useState('本轮文件变更')
  const [changes, setChanges] = useState<GitHubSyncChange[]>([])
  const [changesTruncated, setChangesTruncated] = useState(false)
  const reloadTimerRef = useRef<number | null>(null)
  const autoStatusKeyRef = useRef<string | null>(null)

  const endpoint = `/project/${projectId}/github-sync`
  const login = state.account?.login
  const target = state.target

  const loadState = useCallback(async () => {
    setError(null)
    const nextState = await getJSON<GitHubSyncState>(endpoint)
    setState(nextState)
    setRemoteUrl(nextState.remoteUrl || '')
    setBranch(nextState.branch || DEFAULT_BRANCH)
  }, [endpoint])

  useEffect(() => {
    loadState().catch(error => {
      setError(errorMessage(error))
    })
  }, [loadState])

  useEffect(() => {
    if (!state.account || loadingAction) return
    let active = true
    function updateAccount() {
      const returningFromGitHub = refreshPickerOnFocus.current
      refreshPickerOnFocus.current = false
      getGitHubAccount()
        .then(account => {
          if (!active || (!returningFromGitHub && account?.login === login))
            return
          setPickerVersion(version => version + 1)
          setState(previous => ({ ...previous, account }))
          setManual(false)
          setToken('')
          setForce(false)
          setMessage(null)
          setError(null)
          setChanges([])
          autoStatusKeyRef.current = null
        })
        .catch(() => {
          if (active) setError('无法更新 GitHub 绑定状态。')
        })
    }
    window.addEventListener('focus', updateAccount)
    return () => {
      active = false
      window.removeEventListener('focus', updateAccount)
    }
  }, [login, loadingAction, state.account])

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current) {
        window.clearTimeout(reloadTimerRef.current)
      }
    }
  }, [])

  const runAction = useCallback(
    async (action: string, task: () => Promise<string | ActionFeedback>) => {
      setLoadingAction(action)
      setError(null)
      setMessage(null)
      setChangeTitle('本轮文件变更')
      setChanges([])
      setChangesTruncated(false)
      if (reloadTimerRef.current) {
        window.clearTimeout(reloadTimerRef.current)
        reloadTimerRef.current = null
      }
      try {
        const feedback = await task()
        if (typeof feedback === 'string') {
          setMessage(feedback)
        } else {
          setMessage(feedback.message)
          setChangeTitle(feedback.changeTitle || '本轮文件变更')
          setChanges(feedback.changes || [])
          setChangesTruncated(feedback.changesTruncated === true)
          if (feedback.reloadAfterMs) {
            reloadTimerRef.current = window.setTimeout(() => {
              window.location.reload()
            }, feedback.reloadAfterMs)
          }
        }
      } catch (error) {
        setMessage(null)
        setError(errorMessage(error))
      } finally {
        setLoadingAction(null)
      }
    },
    [],
  )

  const readGitStatus = useCallback(
    async (statusToken: string) => {
      setMessage('正在保存本地修改...')
      await openDocs.awaitBufferedOps(
        signalWithTimeout(signal, SAVE_BEFORE_SYNC_TIMEOUT_MS),
      )
      if (openDocs.hasUnsavedChanges()) {
        throw new Error('local_changes_not_saved')
      }
      setMessage('正在检查 GitHub 状态...')
      return await postJSON<GitHubSyncStatusResult>(`${endpoint}/status`, {
        body: { target, token: statusToken || undefined },
        signal,
        swallowAbortError: false,
      })
    },
    [endpoint, openDocs, signal, target],
  )

  const runGitStatus = useCallback(
    (statusToken: string) => {
      void runAction('status', async () => {
        const result = await readGitStatus(statusToken)
        return {
          message: gitStatusMessage(result),
          changes: gitStatusChanges(result),
          changesTruncated:
            result.localChangesTruncated === true ||
            result.remoteChangesTruncated === true,
          changeTitle: '当前与 GitHub 的文件差异',
        }
      })
    },
    [readGitStatus, runAction],
  )

  const confirmSync = useCallback(
    async (action: 'pull' | 'push') => {
      const { confirmed, comparison } = await confirmGitHubSync({
        action,
        force,
        getStatus: () => readGitStatus(token),
        confirm: message => window.confirm(message),
      })
      if (comparison) {
        setChangeTitle('当前与 GitHub 的文件差异')
        setChanges(gitStatusChanges(comparison))
        setChangesTruncated(
          comparison.localChangesTruncated === true ||
            comparison.remoteChangesTruncated === true,
        )
      }
      return confirmed
    },
    [force, readGitStatus, token],
  )

  useEffect(() => {
    if (
      !state.linked ||
      loadingAction !== null ||
      message ||
      error ||
      changes.length > 0
    ) {
      return
    }

    const statusKey = [
      state.remoteUrl || '',
      state.branch || DEFAULT_BRANCH,
      state.lastSyncedCommit || '',
    ].join(':')
    if (autoStatusKeyRef.current === statusKey) {
      return
    }

    autoStatusKeyRef.current = statusKey
    runGitStatus('')
  }, [
    changes.length,
    error,
    loadingAction,
    message,
    runGitStatus,
    state.branch,
    state.lastSyncedCommit,
    state.linked,
    state.remoteUrl,
  ])

  const handleLink = useCallback(() => {
    void runAction('link', async () => {
      const nextState = await postJSON<GitHubSyncState>(`${endpoint}/link`, {
        body: {
          remoteUrl,
          branch: branch || DEFAULT_BRANCH,
        },
      })
      setState(nextState)
      setRemoteUrl(nextState.remoteUrl || '')
      setBranch(nextState.branch || DEFAULT_BRANCH)
      setForce(false)
      setToken('')
      return '仓库已绑定。'
    })
  }, [branch, endpoint, remoteUrl, runAction])

  const handleUnlink = useCallback(() => {
    if (!window.confirm('解除绑定后不会删除 GitHub 仓库或项目文件。继续吗？')) {
      return
    }
    void runAction('unlink', async () => {
      await deleteJSON(`${endpoint}/link`)
      await loadState()
      setToken('')
      setForce(false)
      return '仓库绑定已解除。'
    })
  }, [endpoint, loadState, runAction])

  const handleStatus = useCallback(() => {
    runGitStatus(token)
  }, [runGitStatus, token])

  const handlePull = useCallback(() => {
    void runAction('pull', async () => {
      if (!(await confirmSync('pull'))) {
        return '已取消拉取，未替换项目文件。'
      }
      setMessage('正在从 GitHub 拉取...')
      const result = await postJSON<GitHubSyncResult>(`${endpoint}/pull`, {
        body: {
          target,
          token: token || undefined,
        },
      })
      await loadState()
      return {
        message: `已从 GitHub 拉取 ${shortCommit(
          result.commit,
        )}。页面将在 5 秒后自动刷新。`,
        changes: result.changes,
        changesTruncated: result.changesTruncated,
        reloadAfterMs: result.reloadRequired === false ? undefined : 5000,
      }
    })
  }, [confirmSync, endpoint, loadState, runAction, target, token])

  const handlePush = useCallback(() => {
    void runAction('push', async () => {
      if (!(await confirmSync('push'))) {
        return '已取消推送，未修改 GitHub 远端。'
      }
      setMessage('正在保存本地修改...')
      await openDocs.awaitBufferedOps(
        signalWithTimeout(signal, SAVE_BEFORE_SYNC_TIMEOUT_MS),
      )
      if (openDocs.hasUnsavedChanges()) {
        throw new Error('local_changes_not_saved')
      }
      const result = await postJSON<GitHubSyncResult>(`${endpoint}/push`, {
        body: {
          target,
          token: token || undefined,
          force,
        },
      })
      await loadState()
      if (result.status === 'unchanged') {
        return {
          message: '当前项目没有需要推送的改动。',
          changes: [],
          changesTruncated: false,
        }
      }
      return {
        message: `已推送到 GitHub ${shortCommit(result.commit)}。`,
        changes: result.changes,
        changesTruncated: result.changesTruncated,
      }
    })
  }, [
    confirmSync,
    endpoint,
    force,
    loadState,
    openDocs,
    runAction,
    signal,
    target,
    token,
  ])

  const isBusy = loadingAction !== null
  const isLinked = state.linked
  const hasCredential = Boolean(token || (login && !manual))

  return (
    <section className="integrations-panel-sync" aria-label="GitHub sync">
      <div className="integrations-panel-sync-header">
        <div className="integrations-panel-card-icon">
          <MaterialIcon type="sync" />
        </div>
        <div>
          <h3>GitHub 同步</h3>
          {state.account && (
            <p>
              {login && <strong>@{login} </strong>}
              <a
                href="/user/settings#github-sync"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  refreshPickerOnFocus.current = true
                }}
              >
                {login ? '管理账号' : '连接 GitHub 账号'}
              </a>
            </p>
          )}
        </div>
      </div>

      {state.canManage ? (
        <details
          key={target || 'new'}
          open={!isLinked}
          className="integrations-panel-sync-settings"
        >
          <summary>{isLinked ? '更改仓库或分支' : '绑定 GitHub 仓库'}</summary>
          <GitHubTargetFields
            key={`${login}:${pickerVersion}`}
            connected={Boolean(login)}
            remoteUrl={remoteUrl}
            branch={branch}
            onChange={(url, nextBranch) => {
              setRemoteUrl(url)
              setBranch(nextBranch)
            }}
            disabled={isBusy}
          />
          {login && (
            <a
              href={state.account?.installUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                refreshPickerOnFocus.current = true
              }}
            >
              选择授权仓库
            </a>
          )}
          <div className="integrations-panel-sync-actions">
            <OLButton
              size="sm"
              variant={isLinked ? 'secondary' : 'primary'}
              onClick={handleLink}
              isLoading={loadingAction === 'link'}
              disabled={isBusy || !remoteUrl}
              leadingIcon="link"
            >
              {isLinked ? '更新绑定' : '绑定仓库'}
            </OLButton>
            {isLinked && (
              <OLButton
                size="sm"
                variant="danger-ghost"
                onClick={handleUnlink}
                isLoading={loadingAction === 'unlink'}
                disabled={isBusy}
                leadingIcon="link_off"
              >
                解除绑定
              </OLButton>
            )}
          </div>
        </details>
      ) : (
        !isLinked &&
        state.canManage === false && <p>项目所有者或管理员尚未绑定仓库。</p>
      )}

      {isLinked && (
        <>
          <div className="integrations-panel-sync-status">
            <span>
              {state.remoteUrl
                ?.replace('https://github.com/', '')
                .replace(/\.git$/, '')}
            </span>
            <strong>{state.branch || DEFAULT_BRANCH}</strong>
            {state.lastSyncedCommit && (
              <code>{shortCommit(state.lastSyncedCommit)}</code>
            )}
          </div>

          {login && (
            <label className="integrations-panel-sync-check">
              <input
                type="checkbox"
                checked={manual}
                onChange={event => {
                  setManual(event.target.checked)
                  setToken('')
                  setForce(false)
                }}
                disabled={isBusy}
              />
              <span>临时使用个人 Token</span>
            </label>
          )}
          {(!login || manual) && (
            <label className="integrations-panel-sync-field">
              <span>GitHub token</span>
              <input
                className="form-control"
                type="password"
                autoComplete="off"
                value={token}
                onChange={event => setToken(event.target.value)}
                placeholder="只用于本次 pull/push，不会保存"
                disabled={isBusy}
              />
            </label>
          )}

          {state.canWrite && (
            <label className="integrations-panel-sync-check">
              <input
                type="checkbox"
                checked={force}
                onChange={event => setForce(event.target.checked)}
                disabled={isBusy || !hasCredential}
              />
              <span>强制推送</span>
            </label>
          )}

          <div className="integrations-panel-sync-actions">
            <OLButton
              size="sm"
              variant="secondary"
              onClick={handleStatus}
              isLoading={loadingAction === 'status'}
              disabled={isBusy || (manual && !token)}
              leadingIcon="fact_check"
            >
              检查状态
            </OLButton>
            {state.canWrite && (
              <>
                <OLButton
                  size="sm"
                  variant="secondary"
                  onClick={handlePull}
                  isLoading={loadingAction === 'pull'}
                  disabled={isBusy || (manual && !token)}
                  leadingIcon="cloud_download"
                >
                  从 GitHub 拉取
                </OLButton>
                <OLButton
                  size="sm"
                  onClick={handlePush}
                  isLoading={loadingAction === 'push'}
                  disabled={isBusy || !hasCredential}
                  leadingIcon="cloud_upload"
                >
                  推送到 GitHub
                </OLButton>
              </>
            )}
          </div>
        </>
      )}

      {message && (
        <div className="integrations-panel-sync-message" role="status">
          {message}
        </div>
      )}
      {changes.length > 0 && (
        <div className="integrations-panel-sync-changes">
          <span>{changeTitle}</span>
          <ul>
            {changes.map(change => (
              <li
                key={`${change.scope || 'sync'}:${change.status}:${
                  change.oldPath || ''
                }:${change.path}`}
              >
                <strong>
                  {changeStatusLabel(change.status, change.scope)}
                </strong>
                {change.oldPath ? (
                  <>
                    <code>{change.oldPath}</code>
                    <span aria-hidden="true">-&gt;</span>
                  </>
                ) : null}
                <code>{change.path}</code>
              </li>
            ))}
          </ul>
          {changesTruncated && <p>变更文件较多，仅显示部分结果。</p>}
        </div>
      )}
      {error && (
        <div className="integrations-panel-sync-error" role="alert">
          {error}
        </div>
      )}
    </section>
  )
}

function shortCommit(commit?: string) {
  if (!commit) {
    return ''
  }
  return commit.slice(0, 7)
}

function gitStatusMessage(result: GitHubSyncStatusResult) {
  const localCount = changeCountLabel(
    result.localChanges,
    result.localChangesTruncated,
  )
  const remoteCount = changeCountLabel(
    result.remoteChanges,
    result.remoteChangesTruncated,
  )
  const commitSuffix = gitStatusCommitSuffix(result)

  switch (result.syncStatus) {
    case 'local_changes':
      return `本地有 ${localCount} 个待推送文件，远端暂无新变化${commitSuffix}。`
    case 'remote_changes':
      return `远端有 ${remoteCount} 个待拉取文件，本地暂无待推送文件${commitSuffix}。`
    case 'diverged':
      return `本地有 ${localCount} 个待推送文件，远端有 ${remoteCount} 个待拉取文件${commitSuffix}。`
    default:
      return `当前项目与 GitHub 远端一致${commitSuffix}。`
  }
}

function gitStatusChanges(result: GitHubSyncStatusResult) {
  return [
    ...(result.remoteChanges || []).map(change => ({
      ...change,
      scope: 'remote' as GitHubSyncChangeScope,
    })),
    ...(result.localChanges || []).map(change => ({
      ...change,
      scope: 'local' as GitHubSyncChangeScope,
    })),
  ]
}

function changeCountLabel(
  changes: GitHubSyncChange[] | undefined,
  truncated: boolean | undefined,
) {
  return `${changes?.length || 0}${truncated ? '+' : ''}`
}

function gitStatusCommitSuffix(result: GitHubSyncStatusResult) {
  const commits: string[] = []
  if (result.localBaseCommit) {
    commits.push(`本地基准 ${shortCommit(result.localBaseCommit)}`)
  }
  if (result.remoteCommit) {
    commits.push(`远端 ${shortCommit(result.remoteCommit)}`)
  }
  return commits.length > 0 ? `（${commits.join('，')}）` : ''
}

function changeStatusLabel(
  status: GitHubSyncChange['status'],
  scope?: GitHubSyncChangeScope,
) {
  const statusLabel = (() => {
    switch (status) {
      case 'added':
        return '新增'
      case 'modified':
        return '修改'
      case 'deleted':
        return '删除'
      case 'renamed':
        return '重命名'
      case 'copied':
        return '复制'
      default:
        return '变更'
    }
  })()

  switch (scope) {
    case 'local':
      return `本地${statusLabel}`
    case 'remote':
      return `远端${statusLabel}`
    default:
      return statusLabel
  }
}

function errorMessage(error: unknown) {
  if (error instanceof Error && ERROR_MESSAGES[error.message]) {
    return ERROR_MESSAGES[error.message]
  }
  const fetchError = error as FetchError
  const errorCode = fetchError.data?.error
  if (typeof errorCode === 'string' && ERROR_MESSAGES[errorCode]) {
    return ERROR_MESSAGES[errorCode]
  }
  if (typeof fetchError.data?.message === 'string') {
    return fetchError.data.message
  }
  if (typeof errorCode === 'string') {
    return errorCode
  }
  return 'GitHub 同步失败，请稍后重试。'
}
