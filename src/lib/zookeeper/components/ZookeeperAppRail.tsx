import type { ReadonlySignal, Signal } from '@preact/signals-core'
import { useSignals } from '@preact/signals-react/runtime'
import { CustomIcon } from '@src/components/CustomIcon'
import { useApp } from '@src/lib/boot'
import { getFileRoute, PATHS } from '@src/lib/paths'
import { getConversationStatus } from '@src/lib/zookeeper/conversationStatus'
import type { ZookeeperSessionController } from '@src/lib/zookeeper/registry/controller'
import type { ZookeeperSessionEntry } from '@src/lib/zookeeper/registry/runtime'
import { routerService } from '@src/registry/contracts/router'
import { useSelector } from '@xstate/react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

const ZookeeperConversationPanel = lazy(async () => {
  const { ZookeeperConversationPanel } = await import(
    '@src/lib/zookeeper/components/ZookeeperConversationPaneWrapper'
  )
  return { default: ZookeeperConversationPanel }
})

function ConversationButton({
  entry,
  selected,
  onClick,
}: {
  entry: ZookeeperSessionEntry
  selected: boolean
  onClick: () => void
}) {
  const conversation = useSelector(
    entry.controller.actor,
    (snapshot) => snapshot.context.conversation
  )
  const status = getConversationStatus(conversation ?? { exchanges: [] })
  const statusColor = {
    idle: 'bg-4',
    working: 'bg-blue-500 animate-pulse',
    complete: 'bg-ml-green',
    error: 'bg-red-500',
  }[status]
  return (
    <button
      type="button"
      data-testid="zookeeper-app-button"
      aria-label={`${entry.projectName} conversation: ${status}`}
      aria-pressed={selected}
      title={`${entry.projectName}: ${status}`}
      onClick={onClick}
      className={`relative grid h-10 w-10 place-items-center rounded-md ${selected ? 'bg-3 text-primary' : 'text-2 hover:bg-3'}`}
    >
      <CustomIcon name="sparkles" className="h-5 w-5" />
      <span
        className={`absolute bottom-1 right-1 h-2 w-2 rounded-full ${statusColor}`}
      />
    </button>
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
  const [selectedPath, setSelectedPath] = useState<string>()
  const activePath = session.value?.projectPath
  useEffect(() => {
    if (activePath) {
      setSelectedPath(activePath)
    }
  }, [activePath])
  if (!app.auth.isLoggedIn.value) {
    return null
  }
  const entries = sessions.value
  const selected = entries.find((entry) => entry.projectPath === selectedPath)
  const expanded = open.value

  return (
    <aside
      aria-label="Zookeeper conversations"
      className="relative z-20 flex h-full w-14 shrink-0 border-r b-4 bg-1"
    >
      <nav className="flex w-14 shrink-0 flex-col items-center gap-3 overflow-y-auto py-3">
        <Link
          to={PATHS.HOME}
          aria-label="Projects"
          className="grid h-10 w-10 place-items-center rounded-md text-primary hover:bg-3"
          onClick={() => {
            open.value = false
          }}
        >
          <CustomIcon name="folder" className="h-5 w-5" />
        </Link>
        {entries.map((entry) => (
          <ConversationButton
            key={entry.projectPath}
            entry={entry}
            selected={expanded && selected?.projectPath === entry.projectPath}
            onClick={() => {
              const wasSelected =
                expanded && selected?.projectPath === entry.projectPath
              setSelectedPath(entry.projectPath)
              open.value = !wasSelected
              if (entry.projectPath !== activePath) {
                void navigate(getFileRoute(entry.defaultFile))
              }
            }}
          />
        ))}
      </nav>
      {expanded && (
        <div className="absolute bottom-0 left-14 top-0 flex w-[min(24rem,calc(100vw-3.5rem))] min-w-0 flex-col overflow-hidden border-r b-4 bg-1 shadow-xl">
          {selected ? (
            <Suspense fallback={<p className="p-4">Loading Zookeeper...</p>}>
              <ZookeeperConversationPanel
                controller={selected.controller}
                id="zookeeper-app"
                title={selected.projectName}
                onClose={() => {
                  open.value = false
                }}
                selectionRanges={null}
              />
            </Suspense>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-2">
              Open a project to start a Zookeeper conversation.
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
