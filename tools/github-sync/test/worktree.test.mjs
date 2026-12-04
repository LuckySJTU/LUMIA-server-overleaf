// @vitest-environment node

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import Settings from '@overleaf/settings'
import { syncConfirmationMessage } from '../../../services/web/frontend/js/features/integrations-panel/github-sync-confirmation.mjs'

const exec = promisify(execFile)
const features = '../../../services/web/app/src/Features/'
const originalSettings = Settings.githubSync
const originalGitConfig = process.env.GIT_CONFIG_GLOBAL
let manager
let directory
let remote
let seed
let state
let docs

async function git(cwd, ...args) {
  const result = await exec('git', args, { cwd })
  return result.stdout.trim()
}

async function write(root, filename, contents) {
  const target = path.join(root, filename)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, contents)
}

function document(lines) {
  return { _id: 'document', lines: lines.split('\n') }
}

beforeAll(async () => {
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'
  vi.doMock('../../../services/web/app/src/infrastructure/mongodb.mjs', () => ({
    db: {
      githubSyncProjectStates: {
        findOne: async () => state,
        updateOne: async (_, update) => Object.assign(state, update.$set),
      },
    },
  }))
  vi.doMock('../../../services/web/app/src/models/Doc.mjs', () => ({ Doc: {} }))
  vi.doMock('../../../services/web/app/src/models/Project.mjs', () => ({
    Project: {},
  }))
  for (const module of [
    'Chat/ChatApiHandler.mjs',
    'Chat/ChatManager.mjs',
    'Editor/EditorRealTimeController.mjs',
    'FileStore/FileStoreHandler.mjs',
    'History/HistoryManager.mjs',
    'Project/ProjectGetter.mjs',
    'Project/ProjectRootDocManager.mjs',
    'Uploads/FileSystemImportManager.mjs',
    'Project/FolderStructureBuilder.mjs',
    'ThirdPartyDataStore/TpdsProjectFlusher.mjs',
  ]) {
    vi.doMock(features + module, () => ({ default: {} }))
  }
  vi.doMock(features + 'Project/ProjectEntityHandler.mjs', () => ({
    default: {
      promises: {
        getAllDocs: async () => docs,
        getAllFiles: async () => ({}),
      },
    },
  }))
  vi.doMock(features + 'DocumentUpdater/DocumentUpdaterHandler.mjs', () => ({
    default: { promises: { flushProjectToMongo: async () => {} } },
  }))
  vi.doMock(features + 'Docstore/DocstoreManager.mjs', () => ({
    default: { promises: { getAllRanges: async () => [] } },
  }))
  manager = (await import(features + 'GitHubSync/GitHubSyncManager.mjs'))
    .default
})

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'github-sync-test-'))
  remote = path.join(directory, 'remote.git')
  seed = path.join(directory, 'seed')
  await fs.mkdir(seed)
  await git(directory, 'init', '--bare', '--initial-branch=main', remote)
  await git(seed, 'init', '--initial-branch=main')
  await git(seed, 'config', 'user.name', 'Sync test')
  await git(seed, 'config', 'user.email', 'sync-test@example.invalid')
  const files = {
    'main.tex': 'Initial manuscript.\n',
    '.latexmkrc': '$pdf_mode = 1;\n',
    'chapters/intro.tex': 'Introduction.\n',
    '.gitignore': 'new.tex\n*.aux\n.overleaf/\n',
    'chapters/.gitignore': '*.log\n',
    '.gitattributes': '*.tex text\n',
    '.github/workflows/build.yml': 'name: Build\n',
  }
  for (const [filename, contents] of Object.entries(files)) {
    await write(seed, filename, contents)
  }
  await git(seed, 'add', '-A', '--force')
  await git(seed, 'commit', '-m', 'Initial files')
  await git(seed, 'push', remote, 'main')
  state = {
    project_id: 'project',
    branch: 'main',
    remoteUrl: remote,
    lastSyncedCommit: await git(seed, 'rev-parse', 'HEAD'),
  }
  docs = Object.fromEntries(
    ['main.tex', '.latexmkrc', 'chapters/intro.tex'].map(filename => [
      '/' + filename,
      document(files[filename]),
    ]),
  )
  Settings.githubSync = {
    ...originalSettings,
    rootDir: path.join(directory, 'checkouts'),
    proxyUrl: 'none',
  }
})

afterEach(async () => {
  Settings.githubSync = originalSettings
  await fs.rm(directory, { recursive: true, force: true })
})

afterAll(() => {
  if (originalGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = originalGitConfig
  vi.resetModules()
})

async function compare() {
  return await manager.compareWithGitHub({ projectId: 'project' })
}

async function push() {
  return await manager.pushToGitHub({
    projectId: 'project',
    token: 'test-token',
    force: false,
  })
}

it('keeps the post-pull project clean when repository-only files are not imported', async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const comparison = await compare()
    expect(comparison.syncStatus).toBe('clean')
    expect(comparison.localChanges).toEqual([])
    expect(syncConfirmationMessage('pull', comparison)).toBeNull()
  }
  const result = await push()
  expect(result.status).toBe('unchanged')
  expect(await git(remote, 'rev-parse', 'main')).toBe(state.lastSyncedCommit)
})

it('still warns about an actual manuscript edit', async () => {
  docs['/main.tex'] = document('Edited manuscript.\n')
  const comparison = await compare()
  expect(comparison.localChanges).toEqual([
    { status: 'modified', path: 'main.tex' },
  ])
  expect(syncConfirmationMessage('pull', comparison)).not.toBeNull()
})

it('preserves repository-only files when pushing project edits', async () => {
  docs['/main.tex'] = document('Edited manuscript.\n')
  const result = await push()
  expect(result.changes).toEqual([{ status: 'modified', path: 'main.tex' }])
  for (const filename of [
    '.gitignore',
    'chapters/.gitignore',
    '.gitattributes',
    '.github/workflows/build.yml',
  ]) {
    expect(await git(remote, 'show', `main:${filename}`)).toBe(
      await git(seed, 'show', `HEAD:${filename}`),
    )
  }
  expect((await compare()).syncStatus).toBe('clean')
})

it('syncs new project documents even when they match the preserved gitignore', async () => {
  docs['/new.tex'] = document('New section.\n')
  expect((await compare()).localChanges).toEqual([
    { status: 'added', path: 'new.tex' },
  ])
  expect((await push()).changes).toEqual([{ status: 'added', path: 'new.tex' }])
  expect(await git(remote, 'show', 'main:new.tex')).toBe('New section.')
})

it('keeps real deletions, including editable dotfiles, in the change list', async () => {
  delete docs['/.latexmkrc']
  delete docs['/chapters/intro.tex']
  const comparison = await compare()
  expect(comparison.localChanges).toEqual([
    { status: 'deleted', path: '.latexmkrc' },
    { status: 'deleted', path: 'chapters/intro.tex' },
  ])
  expect(syncConfirmationMessage('pull', comparison)).not.toBeNull()
  await push()
  expect(await git(remote, 'show', 'main:chapters/.gitignore')).toBe('*.log')
})

it('uses the project version when a repository-only file exists in the editor', async () => {
  docs['/.gitignore'] = document('*.aux\n')
  expect((await compare()).localChanges).toEqual([
    { status: 'modified', path: '.gitignore' },
  ])
  await push()
  expect(await git(remote, 'show', 'main:.gitignore')).toBe('*.aux')
})

it('removes stale review metadata instead of preserving it as an ignored file', async () => {
  await write(seed, '.overleaf/review.json', '{"version":1,"docs":{}}\n')
  await git(seed, 'add', '--force', '.overleaf/review.json')
  await git(seed, 'commit', '-m', 'Add review metadata')
  await git(seed, 'push', remote, 'main')
  state.lastSyncedCommit = await git(seed, 'rev-parse', 'HEAD')
  expect((await compare()).localChanges).toEqual([
    { status: 'deleted', path: '.overleaf/review.json' },
  ])
  await push()
  expect(await git(remote, 'ls-tree', 'main', '.overleaf/review.json')).toBe('')
})

it('does not add untracked ignored files left in the checkout', async () => {
  await compare()
  await write(
    path.join(Settings.githubSync.rootDir, 'project'),
    'leftover.aux',
    'Not a project file.\n',
  )
  docs['/main.tex'] = document('Edited manuscript.\n')
  expect((await push()).changes).toEqual([
    { status: 'modified', path: 'main.tex' },
  ])
  expect(await git(remote, 'ls-tree', 'main', 'leftover.aux')).toBe('')
})

it('still asks before pushing when the remote gitignore really changed', async () => {
  await write(seed, '.gitignore', '*.aux\n*.log\n')
  await git(seed, 'add', '.gitignore')
  await git(seed, 'commit', '-m', 'Update ignore rules')
  await git(seed, 'push', remote, 'main')
  const comparison = await compare()
  expect(comparison.localChanges).toEqual([])
  expect(comparison.remoteChanges).toEqual([
    { status: 'modified', path: '.gitignore' },
  ])
  expect(syncConfirmationMessage('push', comparison)).not.toBeNull()
  await expect(push()).rejects.toThrow('remote_has_new_commits')
})
