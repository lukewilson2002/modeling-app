import type { ReadonlySignal, Signal } from '@preact/signals-core'
import { useSignals } from '@preact/signals-react/runtime'
import { CustomIcon } from '@src/components/CustomIcon'
import env, { getEnvironmentNameFromEnv } from '@src/env'
import { useApp } from '@src/lib/boot'
import { getHomeProjectDisplayName } from '@src/lib/homeProjects'
import { isDesktop } from '@src/lib/isDesktop'
import { getFileRoute, PATHS } from '@src/lib/paths'
import type { ConversationStatus } from '@src/lib/zookeeper/conversationStatus'
import {
  ProjectConversationList,
  type ProjectConversationRow,
} from '@src/lib/zookeeper/components/ProjectConversationList'
import {
  readProjectConversationOverview,
  type ProjectConversationOverview,
} from '@src/lib/zookeeper/projectConversationOverview'
import type { ZookeeperSessionController } from '@src/lib/zookeeper/registry/controller'
import type { ZookeeperSessionEntry } from '@src/lib/zookeeper/registry/runtime'
import {
  homeProjectActionsService,
  homeProjectEntriesFacet,
  type HomeProjectEntry,
} from '@src/registry/contracts/homeProjects'
import type { FileOperationsRegistryService } from '@src/registry/contracts/fileOperations'
import { routerService } from '@src/registry/contracts/router'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

const ZookeeperConversationPanel = lazy(async () => {
  const { ZookeeperConversationPanel } = await import(
    '@src/lib/zookeeper/components/ZookeeperConversationPaneWrapper'
  )
  return { default: ZookeeperConversationPanel }
})

interface RailConversation {
  key: string
  entry?: ZookeeperSessionEntry
  project: HomeProjectEntry
  projectPath: string
  conversationId?: string
  status: ConversationStatus | 'unknown'
  question?: string
  label: string
}

function conversationKey(projectPath: string, conversationId?: string) {
  return `${projectPath}:${conversationId ?? 'new'}`
}

function projectPathFor(project: HomeProjectEntry) {
  return project.localProjectPath ?? project.projectPath
}

function conversationsFor(
  project: HomeProjectEntry,
  entry: ZookeeperSessionEntry | undefined,
  saved: ProjectConversationOverview | undefined
): RailConversation[] {
  const projectPath = projectPathFor(project)
  if (!projectPath) return []
  const controller = entry?.controller
  const currentId = controller?.currentConversationId.value
  const ids = controller?.conversationIds.value ?? saved?.conversationIds ?? []
  const allIds: (string | undefined)[] = [...ids].toReversed()
  if (currentId && !allIds.includes(currentId)) allIds.unshift(currentId)
  if (allIds.length === 0 && controller) allIds.push(undefined)
  return allIds.map((conversationId, index) => {
    const isCurrent = conversationId === currentId
    const status = conversationId
      ? controller?.conversationStatuses.value.get(conversationId)
      : undefined
    const question = conversationId
      ? controller?.conversationQuestions.value.get(conversationId)
      : undefined
    const summary = conversationId
      ? (controller?.conversationSummaries.value.get(conversationId) ??
        saved?.summaries.get(conversationId))
      : undefined
    return {
      key: conversationKey(projectPath, conversationId),
      entry,
      project,
      projectPath,
      conversationId,
      status: isCurrent
        ? (controller?.currentStatus.value ?? 'unknown')
        : (status ?? 'unknown'),
      question: isCurrent ? controller?.currentQuestion.value : question,
      label: summary || `Conversation ${allIds.length - index}`,
    }
  })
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
      !item.entry ||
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
      aria-label={`Question from ${getHomeProjectDisplayName(item.project)}`}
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

function useProjectOverviews(
  projects: readonly HomeProjectEntry[],
  fileOperations: FileOperationsRegistryService
) {
  const [overviews, setOverviews] = useState<
    ReadonlyMap<string, ProjectConversationOverview>
  >(new Map())
  const paths = useMemo(
    () => projects.map(projectPathFor).filter((path): path is string => !!path),
    [projects]
  )
  useEffect(() => {
    let active = true
    const environmentName = getEnvironmentNameFromEnv(env()) ?? ''
    void Promise.all(
      paths.map(async (path) => {
        try {
          const overview = await readProjectConversationOverview(
            fileOperations,
            path,
            environmentName
          )
          return [path, overview] as const
        } catch {
          return undefined
        }
      })
    ).then((results) => {
      if (active) {
        setOverviews(
          new Map(
            results.filter(
              (result): result is NonNullable<typeof result> => !!result
            )
          )
        )
      }
    })
    return () => {
      active = false
    }
  }, [fileOperations, paths])
  return overviews
}

function useProjectThumbnails(
  projects: readonly HomeProjectEntry[],
  fileOperations: FileOperationsRegistryService
) {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map())
  const paths = useMemo(
    () =>
      projects.flatMap((project) =>
        project.thumbnail?.type === 'local'
          ? [[project.id, project.thumbnail.path] as const]
          : []
      ),
    [projects]
  )
  useEffect(() => {
    let active = true
    const created: string[] = []
    void Promise.all(
      paths.map(async ([id, path]) => {
        try {
          const bytes = await fileOperations.readFile(path)
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: 'image/png' })
          )
          created.push(url)
          return [id, url] as const
        } catch {
          return undefined
        }
      })
    ).then((results) => {
      if (active) {
        setUrls(
          new Map(
            results.filter(
              (result): result is NonNullable<typeof result> => !!result
            )
          )
        )
      }
    })
    return () => {
      active = false
      for (const url of created) URL.revokeObjectURL(url)
    }
  }, [fileOperations, paths])
  return urls
}

export function ZookeeperAppRail({
  session,
  sessions,
  open,
  selectedKey,
}: {
  session: ReadonlySignal<ZookeeperSessionController | undefined>
  sessions: ReadonlySignal<readonly ZookeeperSessionEntry[]>
  open: Signal<boolean>
  selectedKey: Signal<string | undefined>
}) {
  useSignals()
  const app = useApp()
  const navigate = app.registry.required(routerService).navigate
  const projectActions = app.registry.required(homeProjectActionsService)
  const projects = app.registry.observe(homeProjectEntriesFacet).value
  const overviews = useProjectOverviews(projects, app.fileOperations)
  const thumbnailUrls = useProjectThumbnails(projects, app.fileOperations)
  const [questionKey, setQuestionKey] = useState<string>()
  const [pinnedQuestionKey, setPinnedQuestionKey] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const pendingSelection = useRef<
    | {
        projectPath: string
        conversationId?: string
        startNew?: boolean
      }
    | undefined
  >(undefined)
  const previousActive = useRef<{
    projectPath?: string
    conversationId?: string
  }>({})
  const activePath = session.value?.projectPath
  const activeId = session.value?.currentConversationId.value
  const activeController = session.value
  const entries = sessions.value
  const conversations = projects.flatMap((project) => {
    const path = projectPathFor(project)
    return path
      ? conversationsFor(
          project,
          entries.find((entry) => entry.projectPath === path),
          overviews.get(path)
        )
      : []
  })
  const rows: ProjectConversationRow[] = projects.map((project) => {
    const path = projectPathFor(project)
    const projectConversations = conversations.filter(
      (item) => item.project.id === project.id
    )
    return {
      key: project.id,
      title: getHomeProjectDisplayName(project),
      active: path === activePath,
      thumbnailUrl:
        project.thumbnail?.type === 'remote'
          ? project.thumbnail.url
          : thumbnailUrls.get(project.id),
      conversations: projectConversations.map((item) => ({
        key: item.key,
        label: item.label,
        status: item.status,
        question: item.question,
      })),
    }
  })
  const selected =
    conversations.find((item) => item.key === selectedKey.value) ??
    conversations.find(
      (item) =>
        item.projectPath === activePath && item.conversationId === activeId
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
      selectedKey.value === conversationKey(activePath, previous.conversationId)
    ) {
      selectedKey.value = conversationKey(activePath, activeId)
    }
    previousActive.current = {
      projectPath: activePath,
      conversationId: activeId,
    }
  }, [activePath, activeId, selectedKey])

  useEffect(() => {
    const pending = pendingSelection.current
    const controller = activeController
    if (
      !pending ||
      !controller ||
      pending.projectPath !== controller.projectPath
    )
      return
    pendingSelection.current = undefined
    if (pending.startNew) {
      void controller.startConversation()
    } else if (
      pending.conversationId &&
      controller.currentConversationId.value !== pending.conversationId
    ) {
      void controller.openConversation(pending.conversationId)
    }
  }, [activeController])

  if (!app.auth.isLoggedIn.value || !activePath) {
    return null
  }

  const activate = (item: RailConversation) => {
    setExpanded(false)
    selectedKey.value = item.key
    const sameProject = item.projectPath === activePath
    if (!sameProject) {
      pendingSelection.current = {
        projectPath: item.projectPath,
        conversationId: item.conversationId,
      }
      void projectActions
        .open(item.project)
        .then(
          (result) =>
            result?.defaultFile && navigate(getFileRoute(result.defaultFile))
        )
    } else if (
      item.conversationId &&
      item.entry?.controller.currentConversationId.value !== item.conversationId
    ) {
      void item.entry?.controller.openConversation(item.conversationId)
    }
    if (
      item.question &&
      sameProject &&
      item.conversationId === item.entry?.controller.currentConversationId.value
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
      sameProject &&
      activeId === item.conversationId
    open.value = !wasSelected
  }

  const startNew = (projectKey: string) => {
    const project = projects.find((entry) => entry.id === projectKey)
    const projectPath = project && projectPathFor(project)
    if (!project || !projectPath) return
    setExpanded(false)
    selectedKey.value = conversationKey(projectPath)
    open.value = true
    if (projectPath === activePath) {
      void session.value?.startConversation()
      return
    }
    pendingSelection.current = { projectPath, startNew: true }
    void projectActions
      .open(project)
      .then(
        (result) =>
          result?.defaultFile && navigate(getFileRoute(result.defaultFile))
      )
  }

  return (
    <div className="relative w-[8.5rem] shrink-0">
      <aside
        aria-label="Zookeeper conversations"
        className={`absolute inset-y-0 left-0 z-30 border-r b-4 bg-1 ${expanded ? 'w-[23rem] shadow-[8px_0_24px_rgba(0,0,0,0.16)]' : 'w-[8.5rem]'}`}
        onMouseEnter={() => setExpanded(true)}
        onMouseLeave={() => {
          setExpanded(false)
          if (!pinnedQuestionKey) setQuestionKey(undefined)
        }}
        onFocusCapture={() => setExpanded(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setExpanded(false)
        }}
      >
        <div className="flex h-full min-w-0 flex-col overflow-hidden">
          <div className="flex h-11 shrink-0 items-center justify-between border-b b-4 px-3">
            <h2
              aria-label={expanded ? 'Zookeeper' : undefined}
              className="flex flex-1 text-sm font-semibold"
            >
              <Link
                to={PATHS.HOME}
                aria-label="Project Home"
                className={`flex flex-1 items-center gap-2 rounded p-1 hover:bg-3 ${expanded ? '' : 'justify-center'}`}
                title="Zookeeper"
                onClick={() => {
                  open.value = false
                  setQuestionKey(undefined)
                  setPinnedQuestionKey(undefined)
                }}
              >
                <video
                  aria-label="mlEphant"
                  className="h-8 w-8 shrink-0 object-contain"
                  muted
                  autoPlay
                  loop
                  playsInline
                >
                  <source
                    src={`${isDesktop() ? '.' : ''}/zookeeper-idle-1.webm`}
                    type="video/webm"
                  />
                </video>
                {expanded && <span>Zookeeper</span>}
              </Link>
            </h2>
          </div>
          <ProjectConversationList
            rows={rows}
            compact={!expanded}
            onOpenProject={(projectKey) => {
              const projectConversations = conversations.filter(
                (item) => item.project.id === projectKey
              )
              const recent = projectConversations[0]
              if (recent) activate(recent)
              else startNew(projectKey)
            }}
            selectedKey={open.value ? selected?.key : undefined}
            onSelect={(key) => {
              const item = conversations.find(
                (conversation) => conversation.key === key
              )
              if (item) activate(item)
            }}
            onQuestionEnter={(key) => {
              const item = conversations.find(
                (conversation) => conversation.key === key
              )
              if (
                item?.question &&
                item.projectPath === activePath &&
                item.conversationId ===
                  item.entry?.controller.currentConversationId.value &&
                !pinnedQuestionKey
              ) {
                setQuestionKey(key)
              }
            }}
            onNewConversation={startNew}
          />
        </div>
        {question && (
          <QuestionPreview
            item={question}
            top={80}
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
      </aside>
    </div>
  )
}

export function ZookeeperWorkspace({
  session,
  sessions,
  open,
  selectedKey,
}: {
  session: ReadonlySignal<ZookeeperSessionController | undefined>
  sessions: ReadonlySignal<readonly ZookeeperSessionEntry[]>
  open: Signal<boolean>
  selectedKey: Signal<string | undefined>
}) {
  useSignals()
  const active = session.value
  const entry = sessions.value.find(
    (item) => item.projectPath === active?.projectPath
  )
  const currentId = active?.currentConversationId.value
  if (
    !open.value ||
    !entry ||
    (selectedKey.value &&
      selectedKey.value !== conversationKey(entry.projectPath, currentId))
  ) {
    return null
  }
  return (
    <div className="flex h-full w-[min(32rem,calc(100vw-24.5rem))] min-w-0 flex-col overflow-hidden border-r b-4 bg-1">
      <Suspense fallback={<p className="p-4">Loading Zookeeper...</p>}>
        <ZookeeperConversationPanel
          controller={entry.controller}
          id="zookeeper-app"
          title={entry.projectName}
          onClose={() => {
            open.value = false
          }}
          selectionRanges={null}
        />
      </Suspense>
    </div>
  )
}
