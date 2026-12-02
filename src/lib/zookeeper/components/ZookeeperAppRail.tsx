import type { ReadonlySignal, Signal } from '@preact/signals-core'
import { useSignals } from '@preact/signals-react/runtime'
import { CustomIcon } from '@src/components/CustomIcon'
import { useApp } from '@src/lib/boot'
import { getFileRoute, PATHS } from '@src/lib/paths'
import type { ConversationStatus } from '@src/lib/zookeeper/conversationStatus'
import type { ZookeeperSessionController } from '@src/lib/zookeeper/registry/controller'
import type { ZookeeperSessionEntry } from '@src/lib/zookeeper/registry/runtime'
import { routerService } from '@src/registry/contracts/router'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

const ZookeeperConversationPanel = lazy(async () => {
  const { ZookeeperConversationPanel } =
    await import('@src/lib/zookeeper/components/ZookeeperConversationPaneWrapper')
  return { default: ZookeeperConversationPanel }
})

interface RailConversation {
  key: string
  entry: ZookeeperSessionEntry
  conversationId?: string
  status: ConversationStatus | 'unknown'
  question?: string
  label: string
}

const VISIBLE_CONVERSATIONS = 5

function conversationKey(projectPath: string, conversationId?: string) {
  return `${projectPath}:${conversationId ?? 'new'}`
}

function conversationsFor(entries: readonly ZookeeperSessionEntry[]) {
  return entries.toReversed().flatMap((entry) => {
    const controller = entry.controller
    const currentId = controller.currentConversationId.value
    const ids = controller.conversationIds.value.toReversed()
    const allIds = currentId === undefined ? [undefined, ...ids] : ids
    if (currentId !== undefined && !ids.includes(currentId)) {
      allIds.unshift(currentId)
    }
    return allIds.map((conversationId, index): RailConversation => {
      const isCurrent = conversationId === currentId
      const previousStatus = conversationId
        ? controller.conversationStatuses.value.get(conversationId)
        : undefined
      const previousQuestion = conversationId
        ? controller.conversationQuestions.value.get(conversationId)
        : undefined
      const summary = conversationId
        ? controller.conversationSummaries.value.get(conversationId)
        : undefined
      return {
        key: conversationKey(entry.projectPath, conversationId),
        entry,
        conversationId,
        status: isCurrent
          ? controller.currentStatus.value
          : (previousStatus ?? 'unknown'),
        question: isCurrent
          ? controller.currentQuestion.value
          : previousQuestion,
        label: summary
          ? `${entry.projectName}: ${summary}`
          : `${entry.projectName} conversation ${allIds.length - index}`,
      }
    })
  })
}

function StatusMark({ status }: { status: RailConversation['status'] }) {
  if (status === 'idle') {
    return <CustomIcon name="sparkles" className="h-5 w-5" />
  }
  if (status === 'complete') {
    return <CustomIcon name="checkmark" className="h-5 w-5" />
  }
  if (status === 'working') {
    return (
      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-current" />
    )
  }
  if (status === 'error') {
    return <span className="text-xl font-semibold leading-none">!</span>
  }
  if (status === 'question') {
    return <span className="text-xl leading-none">?</span>
  }
  return <span className="h-2.5 w-2.5 rounded-full border-2 border-current" />
}

function questionChoices(question: string) {
  const choices: string[] = []
  const prompt: string[] = []
  for (const line of question.split('\n')) {
    const match = /^\s*(?:[-*]|\d+[.)])\s+(.+)$/.exec(line)
    if (match && choices.length < 4) {
      choices.push(match[1].trim())
    } else {
      prompt.push(line)
    }
  }
  return { prompt: prompt.join('\n').trim(), choices }
}

function ConversationMarker({
  item,
  selected,
  onClick,
  onQuestionEnter,
}: {
  item: RailConversation
  selected: boolean
  onClick: () => void
  onQuestionEnter: () => void
}) {
  return (
    <button
      type="button"
      data-testid="zookeeper-app-button"
      aria-label={`${item.entry.projectName} conversation: ${item.status} (${item.label})`}
      aria-pressed={selected}
      onClick={onClick}
      onMouseEnter={onQuestionEnter}
      className={`grid h-10 w-10 place-items-center rounded-md transition-colors ${
        selected
          ? 'bg-primary/10 text-primary ring-1 ring-primary'
          : 'text-2 hover:bg-3'
      }`}
    >
      <span className="grid h-7 w-7 place-items-center rounded-full border b-4">
        <StatusMark status={item.status} />
      </span>
    </button>
  )
}

function QuestionPreview({
  item,
  top,
  onOpen,
  onClose,
  onDismiss,
}: {
  item: RailConversation
  top: number
  onOpen: () => void
  onClose: () => void
  onDismiss: () => void
}) {
  const [reply, setReply] = useState('')
  const { prompt, choices } = questionChoices(item.question ?? '')
  const sendReply = (message: string) => {
    const answer = message.trim()
    if (
      !answer ||
      item.entry.controller.currentConversationId.value !== item.conversationId
    )
      return
    item.entry.controller.sendOrQueue(answer, undefined, [])
    setReply('')
    onDismiss()
  }
  return (
    <div
      role="dialog"
      aria-label={`Question from ${item.entry.projectName}`}
      className="absolute left-14 top-0 z-30 w-[min(22rem,calc(100vw-3.5rem))] rounded-r-md border b-4 bg-1 p-4 shadow-xl"
      style={{ top }}
      onMouseEnter={onOpen}
      onMouseLeave={onClose}
    >
      <button
        type="button"
        aria-label="Close question"
        onClick={onDismiss}
        className="absolute right-2 top-2 rounded p-1 text-2 hover:bg-3"
      >
        <CustomIcon name="close" className="h-4 w-4" />
      </button>
      <p className="mb-3 whitespace-pre-wrap text-sm">{prompt}</p>
      {choices.length > 0 && (
        <div className="mb-3 grid grid-cols-2 gap-2">
          {choices.map((choice) => (
            <button
              key={choice}
              type="button"
              onClick={() => sendReply(choice)}
              className="rounded border b-4 px-2 py-2 text-sm hover:bg-3"
            >
              {choice}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          sendReply(reply)
        }}
        className="flex gap-2"
      >
        <input
          aria-label="Reply to Zookeeper"
          value={reply}
          onChange={(event) => setReply(event.target.value)}
          className="min-w-0 flex-1 rounded border b-4 bg-1 px-2 py-1 text-sm"
          placeholder="Your answer"
        />
        <button
          type="submit"
          className="rounded bg-primary px-3 py-1 text-sm text-white"
        >
          Send
        </button>
      </form>
    </div>
  )
}

export function ZookeeperAppRail({
  session,
  sessions,
  open,
}: {
  session: ReadonlySignal<ZookeeperSessionController | undefined>
  sessions: ReadonlySignal<readonly ZookeeperSessionEntry[]>
  open: Signal<boolean>
}) {
  useSignals()
  const app = useApp()
  const navigate = app.registry.required(routerService).navigate
  const [selectedKey, setSelectedKey] = useState<string>()
  const [showOlder, setShowOlder] = useState(false)
  const [questionKey, setQuestionKey] = useState<string>()
  const [pinnedQuestionKey, setPinnedQuestionKey] = useState<string>()
  const previousActive = useRef<{
    projectPath?: string
    conversationId?: string
  }>({})
  const activePath = session.value?.projectPath
  const activeId = session.value?.currentConversationId.value
  const entries = sessions.value
  const conversations = conversationsFor(entries)
  const selected =
    conversations.find((item) => item.key === selectedKey) ??
    conversations.find(
      (item) =>
        item.entry.projectPath === activePath &&
        item.conversationId === activeId
    )
  const question = conversations.find(
    (item) => item.key === questionKey && item.question
  )

  useEffect(() => {
    const previous = previousActive.current
    if (
      activePath &&
      previous.projectPath === activePath &&
      previous.conversationId !== activeId &&
      selectedKey === conversationKey(activePath, previous.conversationId)
    ) {
      setSelectedKey(conversationKey(activePath, activeId))
    }
    previousActive.current = {
      projectPath: activePath,
      conversationId: activeId,
    }
  }, [activePath, activeId, selectedKey])

  useEffect(() => {
    if (!selected || !open.value || selected.entry.projectPath !== activePath) {
      return
    }
    const controller = selected.entry.controller
    if (
      selected.conversationId &&
      controller.currentConversationId.value !== selected.conversationId
    ) {
      void controller.openConversation(selected.conversationId)
    }
  }, [activePath, open.value, selected])

  if (!app.auth.isLoggedIn.value || !activePath) {
    return null
  }

  const activate = (item: RailConversation) => {
    setSelectedKey(item.key)
    setShowOlder(false)
    if (item.entry.projectPath !== activePath) {
      void navigate(getFileRoute(item.entry.defaultFile))
    }
    if (
      item.question &&
      item.conversationId === item.entry.controller.currentConversationId.value
    ) {
      open.value = false
      const next = pinnedQuestionKey === item.key ? undefined : item.key
      setPinnedQuestionKey(next)
      setQuestionKey(next)
      return
    }
    setQuestionKey(undefined)
    setPinnedQuestionKey(undefined)
    const wasSelected =
      open.value &&
      selected?.key === item.key &&
      activePath === item.entry.projectPath &&
      activeId === item.conversationId
    open.value = !wasSelected
  }

  return (
    <aside
      aria-label="Zookeeper conversations"
      className="relative z-20 flex h-full w-14 shrink-0 border-r b-4 bg-1"
      onMouseLeave={() => {
        if (!pinnedQuestionKey) setQuestionKey(undefined)
      }}
    >
      <nav className="flex w-14 shrink-0 flex-col items-center gap-2 py-3">
        {conversations.slice(0, VISIBLE_CONVERSATIONS).map((item) => (
          <ConversationMarker
            key={item.key}
            item={item}
            selected={
              (open.value && selected?.key === item.key) ||
              questionKey === item.key
            }
            onClick={() => activate(item)}
            onQuestionEnter={() => {
              if (
                item.question &&
                item.conversationId ===
                  item.entry.controller.currentConversationId.value &&
                !pinnedQuestionKey
              )
                setQuestionKey(item.key)
            }}
          />
        ))}
        {conversations.length > VISIBLE_CONVERSATIONS && (
          <button
            type="button"
            aria-label="More conversations"
            aria-expanded={showOlder}
            onClick={() => setShowOlder(!showOlder)}
            onMouseEnter={() => setShowOlder(true)}
            className="grid h-10 w-10 place-items-center rounded-md text-2 hover:bg-3"
          >
            <CustomIcon name="three-dots" className="h-5 w-5" />
          </button>
        )}
        <Link
          to={PATHS.HOME}
          aria-label="Projects"
          className="mt-auto grid h-10 w-10 place-items-center rounded-md text-2 hover:bg-3"
          onClick={() => {
            open.value = false
            setQuestionKey(undefined)
            setPinnedQuestionKey(undefined)
          }}
        >
          <CustomIcon name="folder" className="h-5 w-5" />
        </Link>
      </nav>
      {showOlder && (
        <div
          className="absolute left-14 top-3 z-30 w-64 max-w-[calc(100vw-3.5rem)] rounded-r-md border b-4 bg-1 p-2 shadow-xl"
          onMouseLeave={() => setShowOlder(false)}
        >
          <h2 className="px-2 pb-2 text-sm font-semibold">
            Older conversations
          </h2>
          <div className="max-h-[50vh] overflow-y-auto shadow-[inset_0_12px_8px_-12px_rgba(0,0,0,0.35),inset_0_-12px_8px_-12px_rgba(0,0,0,0.35)]">
            {conversations.slice(VISIBLE_CONVERSATIONS).map((item) => (
              <button
                key={item.key}
                type="button"
                aria-label={item.label}
                onClick={() => activate(item)}
                className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-sm hover:bg-3"
              >
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border b-4">
                  <StatusMark status={item.status} />
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {question && (
        <QuestionPreview
          item={question}
          top={
            12 +
            conversations.findIndex((item) => item.key === question.key) * 48
          }
          onOpen={() => setQuestionKey(question.key)}
          onClose={() => {
            if (!pinnedQuestionKey) setQuestionKey(undefined)
          }}
          onDismiss={() => {
            setQuestionKey(undefined)
            setPinnedQuestionKey(undefined)
          }}
        />
      )}
      {open.value &&
        selected &&
        selected.entry.projectPath === activePath &&
        selected.conversationId ===
          selected.entry.controller.currentConversationId.value && (
          <div className="absolute bottom-0 left-14 top-0 z-20 flex w-[min(21rem,calc(100vw-3.5rem))] min-w-0 flex-col overflow-hidden border-r b-4 bg-1 shadow-[8px_0_24px_rgba(0,0,0,0.24)]">
            <Suspense fallback={<p className="p-4">Loading Zookeeper...</p>}>
              <ZookeeperConversationPanel
                controller={selected.entry.controller}
                id="zookeeper-app"
                title={selected.entry.projectName}
                onClose={() => {
                  open.value = false
                }}
                selectionRanges={null}
              />
            </Suspense>
          </div>
        )}
    </aside>
  )
}
