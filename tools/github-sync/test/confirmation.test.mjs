import test from 'node:test'
import assert from 'node:assert/strict'
import {
  confirmGitHubSync,
  syncConfirmationMessage,
} from '../../../services/web/frontend/js/features/integrations-panel/github-sync-confirmation.mjs'

for (const action of ['pull', 'push']) {
  for (const syncStatus of [
    'clean',
    'local_changes',
    'remote_changes',
    'diverged',
  ]) {
    test(`${action}: confirmation for ${syncStatus}`, () => {
      const required =
        action === 'pull'
          ? ['local_changes', 'diverged'].includes(syncStatus)
          : ['remote_changes', 'diverged'].includes(syncStatus)
      assert.equal(
        syncConfirmationMessage(action, { syncStatus }) !== null,
        required,
      )
    })
  }
}

test('new remote commits require confirmation even without file differences', () => {
  assert.ok(
    syncConfirmationMessage('push', {
      syncStatus: 'clean',
      remoteCommit: 'new',
      lastSyncedCommit: 'old',
      remoteChanges: [],
    }),
  )
  assert.equal(
    syncConfirmationMessage('push', {
      syncStatus: 'clean',
      remoteCommit: 'same',
      lastSyncedCommit: 'same',
    }),
    null,
  )
})

test('first sync to an existing remote is distinguished from an empty remote branch', () => {
  assert.ok(
    syncConfirmationMessage('push', {
      syncStatus: 'clean',
      remoteCommit: 'existing',
    }),
  )
})

test('push warnings describe the selected force setting without changing it', () => {
  assert.match(
    syncConfirmationMessage('push', { syncStatus: 'remote_changes' }, true),
    /已勾选.*覆盖/,
  )
  assert.match(
    syncConfirmationMessage('push', { syncStatus: 'remote_changes' }, false),
    /未勾选.*不会自动启用/,
  )
})

test('each action checks fresh state before asking for confirmation', async () => {
  const events = []
  let syncStatus = 'clean'
  const options = {
    action: 'pull',
    getStatus: async () => {
      events.push('status')
      return { syncStatus }
    },
    confirm: () => {
      events.push('confirm')
      return false
    },
  }
  assert.equal((await confirmGitHubSync(options)).confirmed, true)
  syncStatus = 'local_changes'
  assert.equal((await confirmGitHubSync(options)).confirmed, false)
  assert.deepEqual(events, ['status', 'status', 'confirm'])
})

test('failed status checks never ask for confirmation or approve the operation', async () => {
  const error = new Error('network failed')
  await assert.rejects(
    confirmGitHubSync({
      action: 'pull',
      getStatus: async () => {
        throw error
      },
      confirm: () => assert.fail('must not ask after a failed status check'),
    }),
    error,
  )
})

test('only pushes may proceed when the remote branch does not exist yet', async () => {
  const error = Object.assign(new Error('not found'), {
    data: { error: 'remote_branch_not_found' },
  })
  const options = {
    getStatus: async () => {
      throw error
    },
    confirm: () => assert.fail('no remote changes to confirm'),
  }
  assert.deepEqual(await confirmGitHubSync({ ...options, action: 'push' }), {
    confirmed: true,
    comparison: null,
  })
  await assert.rejects(confirmGitHubSync({ ...options, action: 'pull' }), error)
})
