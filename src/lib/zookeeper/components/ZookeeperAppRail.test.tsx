import { signal } from '@preact/signals-core'
import { act, fireEvent, render, screen } from '@testing-library/react'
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
    conversationSummaries: signal(new Map()),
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
  return { controller, session, sessions, open, sendOrQueue, openConversation }
}

describe('Zookeeper conversation rail', () => {
  it('hides the modeling rail on Home while preserving project sessions', () => {
    const { session, sessions } = renderRail({
      ids: ['one'],
      currentId: 'one',
    })

    act(() => {
      session.value = undefined
    })

    expect(sessions.value).toHaveLength(1)
    expect(
      screen.queryByRole('complementary', { name: 'Zookeeper conversations' })
    ).not.toBeInTheDocument()
  })

  it('shows older saved conversations in the more list', () => {
    const { controller } = renderRail({
      ids: ['one', 'two', 'three', 'four', 'five', 'six'],
      currentId: 'six',
    })
    const summaries = controller.conversationSummaries as ReturnType<
      typeof signal<ReadonlyMap<string, string>>
    >
    act(() => {
      summaries.value = new Map([['one', 'Make it blue']])
    })

    expect(screen.getAllByTestId('zookeeper-app-button')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'More conversations' }))
    expect(screen.getByText('Older conversations')).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Bracket: Make it blue' })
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

  it('routes a question answer to its project after choosing another project', () => {
    navigate.mockClear()
    const { controller, sessions, sendOrQueue } = renderRail({
      ids: ['bracket-chat'],
      currentId: 'bracket-chat',
    })
    const sendGearAnswer = vi.fn()
    const gearController = {
      ...controller,
      projectPath: '/projects/gear',
      conversationIds: signal(['gear-chat']),
      currentConversationId: signal('gear-chat'),
      currentStatus: signal('question'),
      currentQuestion: signal('Should the gear be 10 mm?'),
      sendOrQueue: sendGearAnswer,
    } as unknown as ZookeeperSessionController
    act(() => {
      sessions.value = [
        sessions.value[0],
        {
          controller: gearController,
          defaultFile: '/projects/gear/main.kcl',
          projectName: 'Gear',
          projectPath: '/projects/gear',
        },
      ]
    })

    fireEvent.click(
      screen.getByRole('button', { name: /Gear conversation: question/ })
    )
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Reply to Zookeeper' }),
      { target: { value: '10 mm' } }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(navigate).toHaveBeenCalledWith('/file/%2Fprojects%2Fgear%2Fmain.kcl')
    expect(sendGearAnswer).toHaveBeenCalledWith('10 mm', undefined, [])
    expect(sendOrQueue).not.toHaveBeenCalled()
  })

  it('waits for project navigation before showing that project conversation', async () => {
    navigate.mockClear()
    const { controller, session, sessions } = renderRail({
      ids: ['bracket-chat'],
      currentId: 'bracket-chat',
    })
    const gearController = {
      ...controller,
      projectPath: '/projects/gear',
      conversationIds: signal(['gear-chat']),
      currentConversationId: signal('gear-chat'),
    } as unknown as ZookeeperSessionController
    act(() => {
      sessions.value = [
        sessions.value[0],
        {
          controller: gearController,
          defaultFile: '/projects/gear/main.kcl',
          projectName: 'Gear',
          projectPath: '/projects/gear',
        },
      ]
    })

    fireEvent.click(
      screen.getByRole('button', { name: /Gear conversation: complete/ })
    )
    await act(async () => {
      await import('@src/lib/zookeeper/components/ZookeeperConversationPaneWrapper')
    })

    expect(navigate).toHaveBeenCalledWith('/file/%2Fprojects%2Fgear%2Fmain.kcl')
    expect(screen.queryByText('Conversation for Gear')).not.toBeInTheDocument()

    act(() => {
      session.value = gearController
    })
    expect(await screen.findByText('Conversation for Gear')).toBeVisible()
  })
})
