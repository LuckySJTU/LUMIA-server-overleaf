import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import GitHubSyncPanel from '../../../services/web/frontend/js/features/integrations-panel/github-sync-panel'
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
