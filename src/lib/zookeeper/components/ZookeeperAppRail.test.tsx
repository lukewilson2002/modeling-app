import { signal } from '@preact/signals-core'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ZookeeperSessionController } from '@src/lib/zookeeper/registry/controller'
import type { ZookeeperSessionEntry } from '@src/lib/zookeeper/registry/runtime'
import type { HomeProjectEntry } from '@src/registry/contracts/homeProjects'

const navigate = vi.fn()
const openProject = vi.fn(async (project: HomeProjectEntry) => ({
  defaultFile: project.defaultFile || '/projects/bracket/main.kcl',
}))
const projects = signal<HomeProjectEntry[]>([])
const readOverview = vi.fn()

vi.mock('@src/lib/boot', () => ({
  useApp: () => ({
    auth: { isLoggedIn: signal(true) },
    fileOperations: { readFile: vi.fn() },
    registry: {
      required: () => ({ navigate, open: openProject }),
      observe: () => projects,
    },
  }),
}))
vi.mock('@src/lib/zookeeper/projectConversationOverview', () => ({
  readProjectConversationOverview: (...args: unknown[]) =>
    readOverview(...args),
}))
vi.mock(
  '@src/lib/zookeeper/components/ZookeeperConversationPaneWrapper',
  () => ({
    ZookeeperConversationPanel: ({ title }: { title: string }) => (
      <div>Conversation for {title}</div>
    ),
  })
)

import {
  ZookeeperAppRail,
  ZookeeperWorkspace,
} from '@src/lib/zookeeper/components/ZookeeperAppRail'

const bracket: HomeProjectEntry = {
  id: 'bracket',
  source: 'local',
  status: 'local',
  name: 'bracket',
  title: 'Bracket',
  projectPath: '/projects/bracket',
  defaultFile: '/projects/bracket/main.kcl',
  readWriteAccess: true,
  thumbnail: { type: 'remote', url: 'https://example.com/bracket.png' },
}
const gear: HomeProjectEntry = {
  id: 'gear',
  source: 'local',
  status: 'local',
  name: 'gear',
  title: 'Gear',
  projectPath: '/projects/gear',
  defaultFile: '/projects/gear/main.kcl',
  readWriteAccess: true,
}

function controllerFor(
  projectPath: string,
  ids: string[],
  currentId?: string,
  question?: string
) {
  return {
    projectPath,
    conversationIds: signal(ids),
    currentConversationId: signal(currentId),
    currentStatus: signal(question ? 'question' : 'complete'),
    currentQuestion: signal(question),
    conversationStatuses: signal(new Map()),
    conversationQuestions: signal(new Map()),
    conversationSummaries: signal(new Map()),
    openConversation: vi.fn(async () => undefined),
    startConversation: vi.fn(async () => undefined),
    sendOrQueue: vi.fn(),
  } as unknown as ZookeeperSessionController
}

function renderRail({
  ids = ['one'],
  currentId = 'one',
  question,
  hover = true,
}: {
  ids?: string[]
  currentId?: string
  question?: string
  hover?: boolean
} = {}) {
  const controller = controllerFor(
    '/projects/bracket',
    ids,
    currentId,
    question
  )
  const session = signal<ZookeeperSessionController | undefined>(controller)
  const sessions = signal<readonly ZookeeperSessionEntry[]>([
    {
      controller,
      defaultFile: '/projects/bracket/main.kcl',
      projectName: 'Bracket',
      projectPath: '/projects/bracket',
    },
  ])
  const open = signal(false)
  const selectedKey = signal<string | undefined>(undefined)
  render(
    <MemoryRouter>
      <ZookeeperAppRail
        session={session}
        sessions={sessions}
        open={open}
        selectedKey={selectedKey}
      />
      <main aria-label="Conversation workspace">
        <ZookeeperWorkspace
          session={session}
          sessions={sessions}
          open={open}
          selectedKey={selectedKey}
        />
      </main>
    </MemoryRouter>
  )
  if (hover) {
    fireEvent.mouseEnter(
      screen.getByRole('complementary', { name: 'Zookeeper conversations' })
    )
  }
  return { controller, session, sessions, open }
}

beforeEach(() => {
  navigate.mockClear()
  openProject.mockClear()
  projects.value = [bracket, gear]
  readOverview.mockImplementation(async (_files: unknown, path: string) =>
    path === '/projects/gear'
      ? {
          conversationIds: ['gear-one'],
          summaries: new Map([['gear-one', 'Add teeth']]),
        }
      : { conversationIds: [], summaries: new Map() }
  )
})

describe('Zookeeper project conversation rail', () => {
  it('reveals summaries on hover and collapses without closing the selected conversation', async () => {
    const { open } = renderRail({ hover: false })
    const rail = screen.getByRole('complementary', {
      name: 'Zookeeper conversations',
    })
    expect(within(rail).getByRole('img', { name: 'Bracket' })).toBeVisible()
    expect(within(rail).getByRole('img', { name: 'mlEphant' })).toBeVisible()
    expect(within(rail).queryByText('Zookeeper')).toBeNull()
    expect(
      screen.queryByRole('button', { name: /Bracket: Conversation 1/ })
    ).toBeNull()

    fireEvent.mouseEnter(rail)
    expect(
      within(rail).getByRole('heading', { name: 'Zookeeper' })
    ).toBeVisible()
    expect(within(rail).getByRole('img', { name: 'mlEphant' })).toBeVisible()
    fireEvent.click(
      screen.getByRole('button', { name: /Bracket: Conversation 1/ })
    )
    expect(await screen.findByText('Conversation for Bracket')).toBeVisible()

    fireEvent.mouseLeave(rail)
    expect(
      screen.queryByRole('button', { name: /Bracket: Conversation 1/ })
    ).toBeNull()
    expect(open.value).toBe(true)
    expect(screen.getByText('Conversation for Bracket')).toBeVisible()

    fireEvent.focus(within(rail).getByRole('link', { name: 'Project Home' }))
    expect(
      screen.getByRole('button', { name: /Bracket: Conversation 1/ })
    ).toBeVisible()
  })

  it('opens the most recent conversation from the compact project thumbnail', async () => {
    const { open } = renderRail({ hover: false })
    fireEvent.click(screen.getByRole('button', { name: 'Open Bracket' }))
    expect(open.value).toBe(true)
    expect(await screen.findByText('Conversation for Bracket')).toBeVisible()
  })

  it('hides on Home while preserving the project sessions', () => {
    const { session, sessions } = renderRail()
    act(() => {
      session.value = undefined
    })
    expect(sessions.value).toHaveLength(1)
    expect(
      screen.queryByRole('complementary', { name: 'Zookeeper conversations' })
    ).toBeNull()
  })

  it('shows project thumbnails and saved conversations from unopened projects', async () => {
    const { controller } = renderRail({
      ids: ['one', 'two', 'three', 'four'],
      currentId: 'four',
    })
    const summaries = controller.conversationSummaries as ReturnType<
      typeof signal<ReadonlyMap<string, string>>
    >
    act(() => {
      summaries.value = new Map([
        ['four', 'Make it blue'],
        ['three', 'Change to 9 mm'],
        ['two', 'Add a fillet'],
        ['one', 'Start the bracket'],
      ])
    })
    const bracketRow = screen.getByRole('group', {
      name: 'Bracket conversations',
    })
    expect(
      within(bracketRow).getByRole('img', { name: 'Bracket' })
    ).toHaveAttribute('src', 'https://example.com/bracket.png')
    expect(
      within(bracketRow).getByRole('button', { name: /Make it blue/ })
    ).toBeVisible()
    expect(
      within(bracketRow).getByRole('button', { name: /Change to 9 mm/ })
    ).toBeVisible()
    expect(
      within(bracketRow).getByRole('button', { name: /Add a fillet/ })
    ).toBeVisible()
    expect(
      within(bracketRow).queryByRole('button', { name: /Start the bracket/ })
    ).toBeNull()
    fireEvent.click(
      within(bracketRow).getByRole('button', {
        name: 'Show more conversations',
      })
    )
    expect(
      within(bracketRow).getByRole('button', { name: /Start the bracket/ })
    ).toBeVisible()
    expect(
      await screen.findByRole('button', { name: /Gear: Add teeth/ })
    ).toBeVisible()
  })

  it('opens a question preview and sends the answer to that conversation', () => {
    const { controller } = renderRail({
      question: 'Should this be 9 mm or 10 mm?',
    })
    const sendAnswer = vi.spyOn(controller, 'sendOrQueue')
    fireEvent.mouseEnter(
      screen.getByRole('button', { name: /Bracket: Conversation 1/ })
    )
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
    expect(sendAnswer).toHaveBeenCalledWith('10 mm', undefined, [])
  })

  it('navigates to an unopened project and selects its saved conversation', async () => {
    const { controller, session, sessions } = renderRail()
    const sendAnswer = vi.spyOn(controller, 'sendOrQueue')
    fireEvent.click(
      await screen.findByRole('button', { name: /Gear: Add teeth/ })
    )
    await waitFor(() => {
      expect(openProject).toHaveBeenCalledWith(gear)
      expect(navigate).toHaveBeenCalledWith(
        '/file/%2Fprojects%2Fgear%2Fmain.kcl'
      )
    })
    const gearController = controllerFor(
      '/projects/gear',
      ['gear-one'],
      'other'
    )
    const openSavedConversation = vi.spyOn(gearController, 'openConversation')
    act(() => {
      sessions.value = [
        ...sessions.value,
        {
          controller: gearController,
          defaultFile: '/projects/gear/main.kcl',
          projectName: 'Gear',
          projectPath: '/projects/gear',
        },
      ]
      session.value = gearController
    })
    await waitFor(() =>
      expect(openSavedConversation).toHaveBeenCalledWith('gear-one')
    )
    expect(sendAnswer).not.toHaveBeenCalled()
  })

  it('keeps the project list visible when a conversation is selected', async () => {
    const { open } = renderRail()
    fireEvent.click(
      screen.getByRole('button', { name: /Bracket: Conversation 1/ })
    )
    expect(open.value).toBe(true)
    expect(await screen.findByText('Conversation for Bracket')).toBeVisible()
    expect(
      within(
        screen.getByRole('main', { name: 'Conversation workspace' })
      ).getByText('Conversation for Bracket')
    ).toBeVisible()
    expect(
      within(
        screen.getByRole('complementary', { name: 'Zookeeper conversations' })
      ).queryByText('Conversation for Bracket')
    ).toBeNull()
    expect(
      screen.getByRole('group', { name: 'Gear conversations' })
    ).toBeVisible()
    fireEvent.mouseEnter(
      screen.getByRole('complementary', { name: 'Zookeeper conversations' })
    )
    fireEvent.click(
      screen.getByRole('button', { name: /Bracket: Conversation 1/ })
    )
    expect(open.value).toBe(false)
    expect(screen.queryByText('Conversation for Bracket')).toBeNull()
    expect(
      screen.getByRole('group', { name: 'Bracket conversations' })
    ).toBeVisible()
  })
})
