import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ProjectConversationList } from '@src/lib/zookeeper/components/ProjectConversationList'

it('groups three conversation summaries beside each project thumbnail and expands the rest inline', () => {
  const select = vi.fn()
  render(
    <ProjectConversationList
      selectedKey="bracket:four"
      onSelect={select}
      onQuestionEnter={() => undefined}
      rows={[
        {
          key: 'bracket',
          title: 'Bracket',
          thumbnailUrl: 'https://example.com/bracket.png',
          conversations: [
            { key: 'bracket:four', label: 'Make it blue', status: 'complete' },
            {
              key: 'bracket:three',
              label: 'Change to 9 mm',
              status: 'working',
            },
            { key: 'bracket:two', label: 'Add a fillet', status: 'question' },
            {
              key: 'bracket:one',
              label: 'Start the bracket',
              status: 'complete',
            },
          ],
        },
        {
          key: 'gear',
          title: 'Gear',
          conversations: [
            { key: 'gear:one', label: 'Add teeth', status: 'complete' },
          ],
        },
      ]}
    />
  )

  const bracket = screen.getByRole('group', { name: 'Bracket conversations' })
  expect(within(bracket).getByRole('img', { name: 'Bracket' })).toHaveAttribute(
    'src',
    'https://example.com/bracket.png'
  )
  expect(
    within(bracket).getByRole('button', { name: /Make it blue/ })
  ).toBeVisible()
  expect(
    within(bracket).getByRole('button', { name: /Change to 9 mm/ })
  ).toBeVisible()
  expect(
    within(bracket).getByRole('button', { name: /Add a fillet/ })
  ).toBeVisible()
  expect(
    within(bracket).queryByRole('button', { name: /Start the bracket/ })
  ).toBeNull()
  expect(
    screen.getByRole('group', { name: 'Gear conversations' })
  ).toBeVisible()

  fireEvent.click(
    within(bracket).getByRole('button', { name: 'Show more conversations' })
  )
  fireEvent.click(
    within(bracket).getByRole('button', { name: /Start the bracket/ })
  )
  expect(select).toHaveBeenCalledWith('bracket:one')
})
