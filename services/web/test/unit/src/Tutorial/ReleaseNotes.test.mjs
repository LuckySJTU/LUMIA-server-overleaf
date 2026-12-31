import { expect, vi } from 'vitest'

describe('Release notes', function () {
  const notes = { key: 'lumia-release-new', title: 'New release' }
  const field = `completedTutorials.${notes.key}`
  let claim, updateUser, getReleaseNotes

  beforeEach(async function () {
    updateUser = vi.fn()
    getReleaseNotes = vi.fn().mockReturnValue(notes)
    vi.doMock('../../../../app/src/Features/User/UserUpdater.mjs', () => ({
      default: { promises: { updateUser } },
    }))
    vi.doMock('../../../../app/src/Features/Tutorial/ReleaseNotes.mjs', () => ({
      default: getReleaseNotes,
    }))
    const { default: controller } =
      await import('../../../../app/src/Features/Tutorial/TutorialController.mjs')
    claim = async (key = notes.key, userId = 'alice') => {
      const req = {
        session: { user: { _id: userId } },
        params: { releaseKey: key },
      }
      const res = { set: vi.fn(), json: vi.fn() }
      await controller.claimReleaseNotes(req, res, (error) => {
        throw error
      })
      expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store')
      return res.json.mock.calls[0][0].notes
    }
  })

  afterEach(function () {
    vi.doUnmock('../../../../app/src/Features/User/UserUpdater.mjs')
    vi.doUnmock('../../../../app/src/Features/Tutorial/ReleaseNotes.mjs')
  })

  it('only returns content to the tab that records the release', async function () {
    updateUser
      .mockResolvedValueOnce({ modifiedCount: 1 })
      .mockResolvedValueOnce({ modifiedCount: 0 })
    expect(await Promise.all([claim(), claim()])).to.deep.equal([notes, null])
    expect(updateUser).toHaveBeenCalledWith(
      { _id: 'alice', [field]: { $exists: false } },
      { $set: { [field]: { state: 'completed', updatedAt: expect.any(Date) } } }
    )
  })

  it('uses the signed-in account for each claim', async function () {
    updateUser.mockResolvedValue({ modifiedCount: 1 })
    await claim(notes.key, 'bob')
    expect(updateUser.mock.calls[0][0]._id).to.equal('bob')
  })

  it('ignores stale tabs and paused releases without writing', async function () {
    expect(await claim('lumia-release-old')).to.be.null
    getReleaseNotes.mockReturnValue(null)
    expect(await claim()).to.be.null
    expect(updateUser).not.toHaveBeenCalled()
  })
})
