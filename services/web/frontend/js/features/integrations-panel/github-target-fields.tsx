import { useEffect, useState } from 'react'
import { getJSON } from '@/infrastructure/fetch-json'
import OLButton from '@/shared/components/ol/ol-button'

type Option = { id?: number; name: string; defaultBranch?: string }
type Page = { items: Option[]; more: boolean }

function GitHubSelect({
  label,
  path,
  value,
  onSelect,
  disabled,
}: {
  label: string
  path: string
  value: string
  onSelect: (item: Option) => void
  disabled: boolean
}) {
  const [items, setItems] = useState<Option[]>([])
  const [page, setPage] = useState(1)
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    getJSON<Page>(`${path}?page=${page}`, {
      signal: controller.signal,
      swallowAbortError: false,
    })
      .then(({ items, more }) => {
        if (controller.signal.aborted) return
        setItems(previous => previous.concat(items))
        setMore(more)
        setLoading(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setFailed(true)
        setLoading(false)
      })
    return () => controller.abort()
  }, [path, page])

  return (
    <>
      <label className="integrations-panel-sync-field">
        <span>{label}</span>
        <select
          className="form-select"
          value={value}
          disabled={disabled || !items.length}
          onChange={event => {
            const option = items.find(item => item.name === event.target.value)
            if (option) onSelect(option)
          }}
        >
          <option value="" disabled>
            {loading
              ? '正在加载...'
              : items.length
                ? `选择${label}`
                : `暂无可用${label}`}
          </option>
          {value && !items.some(item => item.name === value) && (
            <option value={value}>{value}</option>
          )}
          {items.map(item => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      {failed ? (
        <p role="alert">无法读取{label}，请检查 GitHub 授权或手动输入。</p>
      ) : (
        more && (
          <OLButton
            size="sm"
            variant="ghost"
            disabled={disabled || loading}
            onClick={() => setPage(page + 1)}
          >
            加载更多{label}
          </OLButton>
        )
      )}
    </>
  )
}

export default function GitHubTargetFields({
  connected,
  remoteUrl,
  branch,
  onChange,
  disabled,
}: {
  connected: boolean
  remoteUrl: string
  branch: string
  onChange: (remoteUrl: string, branch: string) => void
  disabled: boolean
}) {
  const [manual, setManual] = useState(Boolean(remoteUrl))
  const [installation, setInstallation] = useState<Option>()
  const [repository, setRepository] = useState('')
  const usePicker = connected && !manual
  return (
    <>
      {usePicker ? (
        <>
          <GitHubSelect
            label="个人账号或组织"
            path="/github-sync/installations"
            value={installation?.name || ''}
            disabled={disabled}
            onSelect={item => {
              setInstallation(item)
              setRepository('')
              onChange('', '')
            }}
          />
          {installation && (
            <GitHubSelect
              key={installation.id}
              label="仓库"
              path={`/github-sync/installations/${installation.id}/repositories`}
              value={repository}
              disabled={disabled}
              onSelect={item => {
                setRepository(item.name)
                onChange(
                  `https://github.com/${item.name}.git`,
                  item.defaultBranch || 'main',
                )
              }}
            />
          )}
          {repository && (
            <GitHubSelect
              key={repository}
              label="分支"
              path={`/github-sync/repos/${repository}/branches`}
              value={branch}
              disabled={disabled}
              onSelect={item => onChange(remoteUrl, item.name)}
            />
          )}
        </>
      ) : (
        <>
          <label className="integrations-panel-sync-field">
            <span>仓库地址</span>
            <input
              className="form-control"
              value={remoteUrl}
              onChange={event => onChange(event.target.value, branch)}
              placeholder="https://github.com/user/repo.git"
              disabled={disabled}
            />
          </label>
          <label className="integrations-panel-sync-field">
            <span>分支</span>
            <input
              className="form-control"
              value={branch}
              onChange={event => onChange(remoteUrl, event.target.value)}
              placeholder="main"
              disabled={disabled}
            />
          </label>
        </>
      )}
      {connected && (
        <OLButton
          size="sm"
          variant="link"
          disabled={disabled}
          onClick={() => {
            if (!usePicker) {
              setInstallation(undefined)
              setRepository('')
              onChange('', '')
            }
            setManual(usePicker)
          }}
        >
          {usePicker ? '手动输入' : '从 GitHub 选择'}
        </OLButton>
      )}
    </>
  )
}
