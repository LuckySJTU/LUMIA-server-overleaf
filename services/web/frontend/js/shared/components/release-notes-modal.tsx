import { useEffect, useRef, useState } from 'react'
import { postJSON } from '@/infrastructure/fetch-json'
import { useTutorialContext } from '@/shared/context/tutorial-context'
import { debugConsole } from '@/utils/debugging'
import getMeta from '@/utils/meta'
import OLButton from './ol/ol-button'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from './ol/ol-modal'

type ReleaseNotes = {
  key: string
  title: string
  paragraphs: string[]
  action?: { label: string; href: string }
}

export default function ReleaseNotesModal() {
  const key = getMeta('ol-ExposedSettings')?.releaseNotesKey
  const {
    currentPopup,
    setCurrentPopup,
    inactiveTutorials,
    deactivateTutorial,
  } = useTutorialContext()
  const [notes, setNotes] = useState<ReleaseNotes | null>(null)
  const requested = useRef(false)

  useEffect(() => {
    if (!key || currentPopup || inactiveTutorials.includes(key)) return

    const claim = async () => {
      if (requested.current || document.hidden) return
      if (document.body.classList.contains('modal-open')) return
      requested.current = true
      try {
        const result = await postJSON<{ notes: ReleaseNotes | null }>(
          `/user/release-notes/${encodeURIComponent(key)}/claim`
        )
        setNotes(result.notes)
      } catch (error) {
        debugConsole.error(error)
      }
    }

    document.addEventListener('visibilitychange', claim)
    void claim()
    return () => document.removeEventListener('visibilitychange', claim)
  }, [key, currentPopup, inactiveTutorials])

  useEffect(() => {
    if (notes && !currentPopup) setCurrentPopup(notes.key)
  }, [notes, currentPopup, setCurrentPopup])

  if (!notes) return null

  const close = () => {
    deactivateTutorial(notes.key)
    setCurrentPopup(null)
    setNotes(null)
  }

  return (
    <OLModal
      show={currentPopup === notes.key}
      onHide={close}
      aria-labelledby="release-notes-title"
      centered
      scrollable
    >
      <OLModalHeader>
        <OLModalTitle id="release-notes-title">
          LUMIA Overleaf 更新
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <h3 className="h4">{notes.title}</h3>
        {notes.paragraphs.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </OLModalBody>
      <OLModalFooter>
        <OLButton
          variant={notes.action ? 'secondary' : 'primary'}
          onClick={close}
        >
          知道了
        </OLButton>
        {notes.action && (
          <OLButton
            href={notes.action.href}
            target="_blank"
            rel="noopener noreferrer"
            trailingIcon="open_in_new"
            onClick={close}
          >
            {notes.action.label}
          </OLButton>
        )}
      </OLModalFooter>
    </OLModal>
  )
}
