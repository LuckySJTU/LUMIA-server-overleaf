import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import GitHubSyncPanel from '../../../services/web/frontend/js/features/integrations-panel/github-sync-panel'
import GitHubAccountSection from '../../../services/web/frontend/js/features/settings/components/github-account-section'
import type { GitHubSyncStatusResult } from '../../../services/web/frontend/js/features/integrations-panel/github-sync-panel'

const mocks = vi.hoisted(() => ({
  getJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  save: vi.fn(),
  unsaved: vi.fn(),
}))

vi.mock('@/infrastructure/fetch-json', () => mocks)
vi.mock('@/shared/context/project-context', () => ({
  useProjectContext: () => ({ projectId: 'project' }),
}))
vi.mock('@/features/ide-react/context/editor-manager-context', () => {
  const openDocs = {
    awaitBufferedOps: mocks.save,
    hasUnsavedChanges: mocks.unsaved,
  }
  return { useEditorManagerContext: () => ({ openDocs }) }
})
vi.mock('@/shared/components/material-icon', () => ({ default: () => null }))
vi.mock('@/shared/components/ol/ol-button', () => ({
  default: ({ children, onClick, disabled }: any) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}))
vi.mock('@/shared/hooks/use-abort-controller', () => {
  const signal = new AbortController().signal
  return { default: () => ({ signal }) }
})
vi.mock('@/utils/abort-signal', () => ({
  signalWithTimeout: (signal: AbortSignal) => signal,
}))

const endpoint = '/project/project/github-sync'
const clean: GitHubSyncStatusResult = {
  syncStatus: 'clean',
  lastSyncedCommit: 'base',
  remoteCommit: 'base',
  localChanges: [],
  remoteChanges: [],
}
const localChanges: GitHubSyncStatusResult = {
  ...clean,
  syncStatus: 'local_changes',
  localChanges: [{ status: 'modified', path: 'main.tex' }],
}
const remoteChanges: GitHubSyncStatusResult = {
  ...clean,
  syncStatus: 'remote_changes',
  remoteCommit: 'new',
  remoteChanges: [{ status: 'modified', path: 'main.tex' }],
}
let comparison: GitHubSyncStatusResult
let statusError: Error | undefined
let order: string[]

beforeEach(() => {
  vi.resetAllMocks()
  comparison = clean
  statusError = undefined
  order = []
  vi.spyOn(window, 'confirm').mockReturnValue(false)
  mocks.getJSON.mockResolvedValue({
    linked: true,
    canWrite: true,
    canManage: true,
    remoteUrl: 'https://github.com/example/project.git',
    branch: 'main',
    lastSyncedCommit: 'base',
  })
  mocks.save.mockImplementation(async () => {
    order.push('save')
  })
  mocks.unsaved.mockReturnValue(false)
  mocks.postJSON.mockImplementation(async (url: string) => {
    const action = url.split('/').pop()!
    order.push(action)
    if (action === 'status') {
      if (statusError) throw statusError
      return comparison
    }
    return { commit: 'result', changes: [], reloadRequired: false }
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function openPanel() {
  render(<GitHubSyncPanel />)
  await screen.findByText(/当前项目与 GitHub 远端一致/)
  mocks.postJSON.mockClear()
  mocks.save.mockClear()
  order = []
  fireEvent.change(screen.getByLabelText('GitHub token'), {
    target: { value: 'test-token' },
  })
}

function didSync(action: string) {
  return mocks.postJSON.mock.calls.some(
    ([url]) => url === `${endpoint}/${action}`,
  )
}

const account = {
  login: 'alice',
  installUrl: 'https://github.com/apps/example/installations/new',
}
const linked = {
  account,
  linked: true,
  canManage: false,
  canWrite: true,
  target: 'https://github.com/team/paper.git#main',
  remoteUrl: 'https://github.com/team/paper.git',
  branch: 'main',
}

describe('GitHub account and project roles', () => {
  it('uses the session for an editor without sending credentials or offering project settings', async () => {
    mocks.getJSON.mockResolvedValue(linked)
    render(<GitHubSyncPanel />)
    await screen.findByText(/当前项目与 GitHub 远端一致/)
    expect(screen.getByText('@alice')).toBeTruthy()
    expect(screen.queryByLabelText('GitHub token')).toBeNull()
    expect(screen.queryByText('更新绑定')).toBeNull()
    expect(screen.queryByText('解除绑定')).toBeNull()
    fireEvent.click(screen.getByText('推送到 GitHub'))
    await screen.findByText(/已推送到 GitHub/)
    fireEvent.click(screen.getByText('从 GitHub 拉取'))
    await screen.findByText(/已从 GitHub 拉取/)
    for (const [, options] of mocks.postJSON.mock.calls) {
      expect(JSON.stringify(options.body)).not.toContain('token')
      expect(options.body.target).toBe(linked.target)
    }
  })

  it('does not expose push or pull to a read-only project member', async () => {
    mocks.getJSON.mockResolvedValue({ ...linked, canWrite: false })
    render(<GitHubSyncPanel />)
    await screen.findByText(/当前项目与 GitHub 远端一致/)
    expect(screen.getByText('检查状态')).toBeTruthy()
    expect(screen.queryByText('从 GitHub 拉取')).toBeNull()
    expect(screen.queryByText('推送到 GitHub')).toBeNull()
  })

  it('keeps a manual token transient and requires explicit selection to use it', async () => {
    mocks.getJSON.mockResolvedValue(linked)
    render(<GitHubSyncPanel />)
    await screen.findByText(/当前项目与 GitHub 远端一致/)
    const toggle = screen.getByLabelText('临时使用个人 Token')
    fireEvent.click(toggle)
    expect(screen.getByText('推送到 GitHub')).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText('GitHub token'), {
      target: { value: 'test' },
    })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.getByLabelText('GitHub token')).toHaveProperty('value', '')
  })

  it('refreshes the actor when returning from the account settings tab', async () => {
    mocks.getJSON
      .mockResolvedValueOnce({
        ...linked,
        account: { installUrl: account.installUrl },
      })
      .mockResolvedValue(account)
    render(<GitHubSyncPanel />)
    await screen.findByText(/当前项目与 GitHub 远端一致/)
    expect(screen.getByText('连接 GitHub 账号').getAttribute('target')).toBe(
      '_blank',
    )
    fireEvent.focus(window)
    await screen.findByText('@alice')
    await waitFor(() =>
      expect(screen.getByText('推送到 GitHub')).toHaveProperty(
        'disabled',
        false,
      ),
    )
  })

  it('reloads installations on return from GitHub even with the same login', async () => {
    mocks.getJSON
      .mockResolvedValueOnce({
        account,
        linked: false,
        canManage: true,
        canWrite: true,
      })
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce(account)
      .mockResolvedValueOnce({ items: [{ name: 'team', id: 7 }] })
    render(<GitHubSyncPanel />)
    await screen.findByText('暂无可用个人账号或组织')
    fireEvent.click(screen.getByText('选择授权仓库'))
    fireEvent.focus(window)
    expect(await screen.findByRole('option', { name: 'team' })).toBeTruthy()
  })

  it('lets owners choose an installation, repository and branch', async () => {
    mocks.getJSON
      .mockResolvedValueOnce({
        account,
        linked: false,
        canManage: true,
        canWrite: true,
      })
      .mockResolvedValueOnce({ items: [{ name: 'team', id: 7 }] })
      .mockResolvedValueOnce({
        items: [{ name: 'team/paper', defaultBranch: 'main' }],
      })
      .mockResolvedValueOnce({
        items: [{ name: 'main' }, { name: 'paper-v2' }],
      })
    mocks.postJSON.mockResolvedValueOnce({
      ...linked,
      canManage: true,
      branch: 'paper-v2',
    })
    render(<GitHubSyncPanel />)
    for (const [label, value] of [
      ['个人账号或组织', 'team'],
      ['仓库', 'team/paper'],
      ['分支', 'paper-v2'],
    ]) {
      await screen.findByRole('option', { name: value })
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    fireEvent.click(screen.getByText('绑定仓库'))
    await screen.findByText('仓库已绑定。')
    expect(mocks.postJSON).toHaveBeenCalledWith(`${endpoint}/link`, {
      body: { remoteUrl: linked.remoteUrl, branch: 'paper-v2' },
    })
  })

  it('disconnects the account without changing any project binding', async () => {
    mocks.getJSON.mockResolvedValue(account)
    mocks.deleteJSON.mockResolvedValue({ revoked: true })
    vi.mocked(window.confirm).mockReturnValue(true)
    render(<GitHubAccountSection />)
    await screen.findByText('已连接 @alice')
    fireEvent.click(screen.getByText('解除绑定'))
    await screen.findByText('连接 GitHub')
    expect(mocks.deleteJSON).toHaveBeenCalledWith('/github-sync/account')
    expect(mocks.deleteJSON).toHaveBeenCalledOnce()
  })
})

describe('GitHub sync confirmations', () => {
  it('uses fresh state for a pull and cancellation never replaces the project', async () => {
    await openPanel()
    comparison = localChanges
    fireEvent.click(screen.getByRole('button', { name: '从 GitHub 拉取' }))
    await screen.findByText('已取消拉取，未替换项目文件。')
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(didSync('pull')).toBe(false)
    expect(order).toEqual(['save', 'status'])
    expect(screen.getByText('main.tex')).toBeTruthy()
  })

  it('does not pull before editor saves and status checks finish', async () => {
    await openPanel()
    comparison = localChanges
    vi.mocked(window.confirm).mockReturnValue(true)
    let finishSave!: () => void
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finishSave = resolve
        }),
    )
    fireEvent.click(screen.getByRole('button', { name: '从 GitHub 拉取' }))
    expect(mocks.postJSON).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
    finishSave()
    await screen.findByText(/已从 GitHub 拉取/)
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(mocks.postJSON).toHaveBeenCalledWith(`${endpoint}/pull`, {
      body: { token: 'test-token' },
    })
  })

  it.each([clean, remoteChanges])(
    'pulls without confirmation when local files are clean ($syncStatus)',
    async state => {
      await openPanel()
      comparison = state
      fireEvent.click(screen.getByRole('button', { name: '从 GitHub 拉取' }))
      await screen.findByText(/已从 GitHub 拉取/)
      expect(window.confirm).not.toHaveBeenCalled()
      expect(didSync('pull')).toBe(true)
    },
  )

  it.each([false, true])(
    'cancelling a push never writes remotely (force=%s)',
    async force => {
      await openPanel()
      comparison = remoteChanges
      if (force) fireEvent.click(screen.getByLabelText('强制推送'))
      fireEvent.click(screen.getByRole('button', { name: '推送到 GitHub' }))
      await screen.findByText('已取消推送，未修改 GitHub 远端。')
      expect(window.confirm).toHaveBeenCalledOnce()
      expect(didSync('push')).toBe(false)
    },
  )

  it.each([false, true])(
    'confirmation preserves the chosen force setting (%s)',
    async force => {
      await openPanel()
      comparison = remoteChanges
      vi.mocked(window.confirm).mockReturnValue(true)
      if (force) fireEvent.click(screen.getByLabelText('强制推送'))
      fireEvent.click(screen.getByRole('button', { name: '推送到 GitHub' }))
      await screen.findByText(/已推送到 GitHub/)
      expect(mocks.postJSON).toHaveBeenCalledWith(`${endpoint}/push`, {
        body: { token: 'test-token', force },
      })
      expect(order).toEqual(['save', 'status', 'save', 'push'])
    },
  )

  it('checks new commits even when the remote file diff is empty', async () => {
    await openPanel()
    comparison = { ...clean, remoteCommit: 'new' }
    fireEvent.click(screen.getByRole('button', { name: '推送到 GitHub' }))
    await screen.findByText('已取消推送，未修改 GitHub 远端。')
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(didSync('push')).toBe(false)
  })

  it('pushes without confirmation when only local changes exist', async () => {
    await openPanel()
    comparison = localChanges
    fireEvent.click(screen.getByRole('button', { name: '推送到 GitHub' }))
    await screen.findByText(/已推送到 GitHub/)
    expect(window.confirm).not.toHaveBeenCalled()
  })

  it.each(['pull', 'push'])(
    'stops %s when status could not be checked',
    async action => {
      await openPanel()
      statusError = new Error('network failed')
      fireEvent.click(
        screen.getByRole('button', {
          name: action === 'pull' ? '从 GitHub 拉取' : '推送到 GitHub',
        }),
      )
      await screen.findByRole('alert')
      expect(window.confirm).not.toHaveBeenCalled()
      expect(didSync(action)).toBe(false)
    },
  )

  it('stops when edits are still unsaved', async () => {
    await openPanel()
    mocks.unsaved.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: '从 GitHub 拉取' }))
    await screen.findByRole('alert')
    expect(mocks.postJSON).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
  })

  it('allows the first push to create a missing remote branch', async () => {
    await openPanel()
    statusError = Object.assign(new Error('not found'), {
      data: { error: 'remote_branch_not_found' },
    })
    fireEvent.click(screen.getByRole('button', { name: '推送到 GitHub' }))
    await screen.findByText(/已推送到 GitHub/)
    expect(window.confirm).not.toHaveBeenCalled()
    expect(didSync('push')).toBe(true)
  })

  it('does not retry with force after the server rejects remote changes', async () => {
    await openPanel()
    comparison = remoteChanges
    vi.mocked(window.confirm).mockReturnValue(true)
    const implementation = mocks.postJSON.getMockImplementation()!
    mocks.postJSON.mockImplementation(async (url, options) => {
      if (url.endsWith('/push'))
        throw Object.assign(new Error('conflict'), {
          data: { error: 'remote_has_new_commits' },
        })
      return implementation(url, options)
    })
    fireEvent.click(screen.getByRole('button', { name: '推送到 GitHub' }))
    await screen.findByRole('alert')
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '推送到 GitHub' }),
      ).toHaveProperty('disabled', false),
    )
    expect(
      mocks.postJSON.mock.calls.filter(([url]) => url.endsWith('/push')),
    ).toEqual([
      [`${endpoint}/push`, { body: { token: 'test-token', force: false } }],
    ])
  })
})
