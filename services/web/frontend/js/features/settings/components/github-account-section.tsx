import { useEffect, useState } from 'react'
import { deleteJSON, postJSON } from '@/infrastructure/fetch-json'
import OLButton from '@/shared/components/ol/ol-button'
import {
  getGitHubAccount,
  type GitHubAccount,
} from '@/features/integrations-panel/github-account'

export default function GitHubAccountSection() {
  const [account, setAccount] = useState<GitHubAccount | null>()
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null)
  const [error, setError] = useState(() =>
    new URLSearchParams(window.location.search).get('github') === 'failed'
      ? 'GitHub 授权未完成，请重新连接。'
      : '',
  )

  useEffect(() => {
    getGitHubAccount()
      .then(setAccount)
      .catch(() => setError('无法读取 GitHub 绑定状态，请刷新重试。'))
  }, [])

  async function connect() {
    setBusy('connect')
    setError('')
    try {
      const { url } = await postJSON<{ url: string }>(
        '/github-sync/oauth/start',
      )
      window.location.assign(url)
    } catch {
      setError('暂时无法连接 GitHub，请稍后重试。')
      setBusy(null)
    }
  }

  async function disconnect() {
    if (
      !account ||
      !window.confirm(
        `解除与 @${account.login} 的绑定？项目与仓库的关联将保留。`,
      )
    ) {
      return
    }
    setBusy('disconnect')
    setError('')
    try {
      const { revoked } = await deleteJSON<{ revoked: boolean }>(
        '/github-sync/account',
      )
      setAccount({ installUrl: account.installUrl })
      if (!revoked) {
        setError(
          '已解除本地绑定。未能确认 GitHub 撤权，请在 GitHub 的授权设置中检查。',
        )
      }
    } catch {
      setError('解除绑定失败，请稍后重试。')
    } finally {
      setBusy(null)
    }
  }

  if (account === null) return null
  return (
    <section id="github-sync" aria-labelledby="github-sync-heading">
      <h3 id="github-sync-heading">GitHub 账号</h3>
      {account ? (
        <>
          <p>{account.login ? `已连接 @${account.login}` : '尚未连接'}</p>
          <div className="d-flex flex-wrap gap-2">
            <OLButton
              variant={account.login ? 'secondary' : 'primary'}
              leadingIcon="link"
              disabled={busy !== null}
              isLoading={busy === 'connect'}
              onClick={connect}
            >
              {account.login ? '重新授权' : '连接 GitHub'}
            </OLButton>
            {account.login && (
              <>
                <OLButton
                  href={account.installUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="secondary"
                  trailingIcon="open_in_new"
                >
                  选择授权仓库
                </OLButton>
                <OLButton
                  href="https://github.com/settings/installations"
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="ghost"
                  trailingIcon="open_in_new"
                >
                  管理仓库权限
                </OLButton>
                <OLButton
                  variant="danger-ghost"
                  leadingIcon="link_off"
                  disabled={busy !== null}
                  isLoading={busy === 'disconnect'}
                  onClick={disconnect}
                >
                  解除绑定
                </OLButton>
              </>
            )}
          </div>
        </>
      ) : (
        !error && <p role="status">正在读取绑定状态...</p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <hr />
    </section>
  )
}
