import { CustomIcon } from '@src/components/CustomIcon'
import type { ConversationStatus } from '@src/lib/zookeeper/conversationStatus'
import { useState } from 'react'

export interface ProjectConversationRow {
  key: string
  title: string
  active?: boolean
  thumbnailUrl?: string
  conversations: readonly {
    key: string
    label: string
    status: ConversationStatus | 'unknown'
    question?: string
  }[]
}

function StatusMark({ status }: { status: ConversationStatus | 'unknown' }) {
  if (status === 'complete') {
    return <CustomIcon name="checkmark" className="h-4 w-4" />
  }
  if (status === 'working') {
    return <span className="h-2 w-2 animate-pulse rounded-full bg-current" />
  }
  if (status === 'question') return <span className="font-semibold">?</span>
  if (status === 'error') return <span className="font-semibold">!</span>
  return <span className="h-2 w-2 rounded-full border border-current" />
}

function ProjectRow({
  row,
  selectedKey,
  onSelect,
  onQuestionEnter,
  onNewConversation,
  compact,
  onOpenProject,
}: {
  row: ProjectConversationRow
  selectedKey?: string
  onSelect: (key: string) => void
  onQuestionEnter: (key: string) => void
  onNewConversation?: (key: string) => void
  compact: boolean
  onOpenProject?: (key: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? row.conversations : row.conversations.slice(0, 3)
  return (
    <div
      role="group"
      aria-label={`${row.title} conversations`}
      data-testid={row.active ? 'zookeeper-active-project' : undefined}
      className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 border-b b-4 px-3 py-3 last:border-b-0"
    >
      <button
        type="button"
        aria-label={`Open ${row.title}`}
        onClick={() => onOpenProject?.(row.key)}
        className="relative h-28 w-28 overflow-hidden rounded-sm bg-3 focus-visible:outline focus-visible:outline-primary"
      >
        {row.thumbnailUrl ? (
          <img
            src={row.thumbnailUrl}
            alt={row.title}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="grid h-full w-full place-items-center text-2">
            <CustomIcon name="folder" className="h-9 w-9" />
          </span>
        )}
        {compact && row.conversations[0] && (
          <span className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-1 text-2">
            <StatusMark status={row.conversations[0].status} />
          </span>
        )}
      </button>
      <div
        className={`min-w-0 ${compact ? 'invisible' : ''}`}
        aria-hidden={compact}
        inert={compact}
      >
        <div className="mb-1 flex items-center gap-1">
          <span
            className="min-w-0 flex-1 truncate text-sm font-semibold"
            title={row.title}
          >
            {row.title}
          </span>
          {onNewConversation && (
            <button
              type="button"
              aria-label={`New conversation in ${row.title}`}
              onClick={() => onNewConversation(row.key)}
              className="rounded px-1 text-sm text-2 hover:bg-3"
            >
              +
            </button>
          )}
        </div>
        {shown.map((conversation) => (
          <button
            key={conversation.key}
            type="button"
            data-testid="zookeeper-conversation-row"
            aria-label={`${row.title}: ${conversation.label}, ${conversation.status}`}
            aria-pressed={selectedKey === conversation.key}
            onClick={() => onSelect(conversation.key)}
            onMouseEnter={() => {
              if (conversation.question) onQuestionEnter(conversation.key)
            }}
            className={`flex h-7 w-full items-center gap-1.5 rounded px-1 text-left text-xs hover:bg-3 ${
              selectedKey === conversation.key
                ? 'bg-primary/10 text-primary'
                : 'text-2'
            }`}
          >
            <span className="grid h-4 w-4 shrink-0 place-items-center">
              <StatusMark status={conversation.status} />
            </span>
            <span className="truncate">{conversation.label}</span>
          </button>
        ))}
        {row.conversations.length === 0 && (
          <p className="px-1 text-xs text-2">No conversations yet</p>
        )}
        {row.conversations.length > 3 && (
          <button
            type="button"
            aria-label={
              expanded ? 'Show fewer conversations' : 'Show more conversations'
            }
            onClick={() => setExpanded(!expanded)}
            className="px-1 py-1 text-xs text-primary hover:underline"
          >
            {expanded ? 'Show fewer' : 'Show more'}
          </button>
        )}
      </div>
    </div>
  )
}

export function ProjectConversationList({
  rows,
  selectedKey,
  onSelect,
  onQuestionEnter,
  onNewConversation,
  compact = false,
  onOpenProject,
}: {
  rows: readonly ProjectConversationRow[]
  selectedKey?: string
  onSelect: (key: string) => void
  onQuestionEnter: (key: string) => void
  onNewConversation?: (key: string) => void
  compact?: boolean
  onOpenProject?: (key: string) => void
}) {
  return (
    <div className="h-full overflow-y-auto shadow-[inset_0_12px_8px_-12px_rgba(0,0,0,0.25),inset_0_-12px_8px_-12px_rgba(0,0,0,0.25)]">
      {rows.map((row) => (
        <ProjectRow
          key={row.key}
          row={row}
          selectedKey={selectedKey}
          onSelect={onSelect}
          onQuestionEnter={onQuestionEnter}
          onNewConversation={onNewConversation}
          compact={compact}
          onOpenProject={onOpenProject}
        />
      ))}
    </div>
  )
}
