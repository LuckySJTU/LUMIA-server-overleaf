import { expect } from 'chai'
import { act, fireEvent, render, screen } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import ReleaseNotesModal from '@/shared/components/release-notes-modal'
import { TutorialProvider } from '@/shared/context/tutorial-context'
import { debugConsole } from '@/utils/debugging'

const notes = {
  key: 'lumia-release-new',
  title: 'New release',
  paragraphs: ['A new feature'],
  action: { label: 'Settings', href: '/user/settings#github-sync' },
}
const url = `/user/release-notes/${notes.key}/claim`

function openPage() {
  return render(
    <TutorialProvider>
      <ReleaseNotesModal />
    </TutorialProvider>
  )
}

describe('<ReleaseNotesModal />', function () {
  let previousMeta: typeof window.metaAttributesCache

  beforeEach(function () {
    previousMeta = window.metaAttributesCache
    window.metaAttributesCache = new Map(previousMeta)
    window.metaAttributesCache.set('ol-ExposedSettings', {
      releaseNotesKey: notes.key,
    })
    window.metaAttributesCache.set('ol-inactiveTutorials', [
      'lumia-release-old',
    ])
    fetchMock.removeRoutes().clearHistory()
  })

  afterEach(function () {
    window.metaAttributesCache = previousMeta
    fetchMock.removeRoutes().clearHistory()
    sinon.restore()
  })

  it('shows the new release once and keeps the current project open', async function () {
    fetchMock.post(url, { notes })
    openPage()
    await screen.findByRole('dialog')
    screen.getByText(notes.title)
    screen.getByText(notes.paragraphs[0])
    const link = screen.getByRole('link', { name: notes.action.label })
    expect(link.getAttribute('href')).to.equal(notes.action.href)
    expect(link.getAttribute('target')).to.equal('_blank')
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    fireEvent(document, new Event('visibilitychange'))
    expect(screen.queryByRole('dialog')).to.be.null
    expect(fetchMock.callHistory.calls()).to.have.length(1)
  })

  it('skips accounts that have already seen this release', function () {
    window.metaAttributesCache.set('ol-inactiveTutorials', [notes.key])
    openPage()
    expect(fetchMock.callHistory.calls()).to.be.empty
  })

  it('allows a text-only announcement to be closed with Escape', async function () {
    fetchMock.post(url, { notes: { ...notes, action: undefined } })
    openPage()
    await screen.findByRole('dialog')
    expect(screen.queryByRole('link')).to.be.null
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    expect(screen.queryByRole('dialog')).to.be.null
  })

  it('does not request notes without an active release key', function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {})
    openPage()
    expect(fetchMock.callHistory.calls()).to.be.empty
  })

  it('waits for a visible tab and respects a claim on another device', async function () {
    fetchMock.post(url, { notes: null })
    const hidden = sinon.stub(document, 'hidden').get(() => true)
    openPage()
    expect(fetchMock.callHistory.calls()).to.be.empty
    hidden.restore()
    fireEvent(document, new Event('visibilitychange'))
    await act(() => fetchMock.callHistory.flush(true))
    expect(fetchMock.callHistory.calls()).to.have.length(1)
    expect(screen.queryByRole('dialog')).to.be.null
  })

  it('leaves the page usable if the request fails', async function () {
    const log = sinon.stub(debugConsole, 'error')
    fetchMock.post(url, 503)
    openPage()
    await act(() => fetchMock.callHistory.flush(true))
    expect(log.calledOnce).to.be.true
    expect(screen.queryByRole('dialog')).to.be.null
  })
})
