import { signal } from '@preact/signals-core'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import type { ZookeeperSessionController } from '@src/lib/zookeeper/registry/controller'
import type { ZookeeperSessionEntry } from '@src/lib/zookeeper/registry/runtime'

const navigate = vi.fn()
vi.mock('@src/lib/boot', () => ({
  useApp: () => ({
    auth: { isLoggedIn: signal(true) },
    registry: { required: () => ({ navigate }) },
  }),
}))
vi.mock(
  '@src/lib/zookeeper/components/ZookeeperConversationPaneWrapper',
  () => ({
    ZookeeperConversationPanel: ({ title }: { title: string }) => (
      <div>Conversation for {title}</div>
    ),
  })
)

import { ZookeeperAppRail } from '@src/lib/zookeeper/components/ZookeeperAppRail'

function renderRail({
  ids,
  currentId,
  question,
}: {
  ids: string[]
  currentId?: string
  question?: string
}) {
  const sendOrQueue = vi.fn()
  const openConversation = vi.fn(async () => undefined)
  const controller = {
    projectPath: '/projects/bracket',
    conversationIds: signal(ids),
    currentConversationId: signal(currentId),
    currentStatus: signal(question ? 'question' : 'complete'),
    currentQuestion: signal(question),
    conversationStatuses: signal(new Map()),
    conversationQuestions: signal(new Map()),
    openConversation,
    sendOrQueue,
  } as unknown as ZookeeperSessionController
  const session = signal<ZookeeperSessionController | undefined>(controller)
  const sessions = signal<readonly ZookeeperSessionEntry[]>([
    {
      controller,
      defaultFile: '/projects/bracket/main.kcl',
      projectName: 'Bracket',
      projectPath: controller.projectPath,
    },
  ])
  const open = signal(false)
  render(
    <MemoryRouter>
      <ZookeeperAppRail session={session} sessions={sessions} open={open} />
    </MemoryRouter>
  )
  return { controller, open, sendOrQueue, openConversation }
}

describe('Zookeeper conversation rail', () => {
  it('shows older saved conversations in the more list', () => {
    renderRail({
      ids: ['one', 'two', 'three', 'four', 'five', 'six'],
      currentId: 'six',
    })

    expect(screen.getAllByTestId('zookeeper-app-button')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'More conversations' }))
    expect(screen.getByText('Older conversations')).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Bracket conversation 1' })
    ).toBeVisible()
  })

  it('opens a question preview and sends the answer to that conversation', () => {
    const { sendOrQueue } = renderRail({
      ids: ['one'],
      currentId: 'one',
      question: 'Should this be 9 mm or 10 mm?',
    })

    fireEvent.mouseEnter(screen.getByTestId('zookeeper-app-button'))
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Should this be 9 mm or 10 mm?'
    )
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Reply to Zookeeper' }),
      {
        target: { value: '10 mm' },
      }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendOrQueue).toHaveBeenCalledWith('10 mm', undefined, [])
  })

  it('offers answer choices from a question with listed options', () => {
    const { sendOrQueue } = renderRail({
      ids: ['one'],
      currentId: 'one',
      question: 'Which size should I use?\n- 9 mm\n- 10 mm',
    })

    fireEvent.click(screen.getByTestId('zookeeper-app-button'))
    fireEvent.click(screen.getByRole('button', { name: '10 mm' }))
    expect(sendOrQueue).toHaveBeenCalledWith('10 mm', undefined, [])
  })

  it('opens an older question before accepting a reply', () => {
    const { controller, sendOrQueue, openConversation } = renderRail({
      ids: ['one', 'two'],
      currentId: 'two',
    })
    const questions = controller.conversationQuestions as ReturnType<
      typeof signal<ReadonlyMap<string, string>>
    >
    questions.value = new Map([['one', 'What size?']])

    fireEvent.click(
      screen.getByRole('button', {
        name: /Bracket conversation: unknown.*conversation 1/,
      })
    )

    expect(openConversation).toHaveBeenCalledWith('one')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(sendOrQueue).not.toHaveBeenCalled()
  })
})
