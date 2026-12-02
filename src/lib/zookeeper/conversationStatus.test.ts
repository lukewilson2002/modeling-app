import {
  getConversationPromptSummary,
  getConversationStatus,
} from '@src/lib/zookeeper/conversationStatus'
import type { Conversation } from '@src/lib/zookeeper/zookeeperManagerMachine'
import { describe, expect, it } from 'vitest'

const conversation = (exchanges: Conversation['exchanges']): Conversation => ({
  exchanges,
})

describe('conversation status', () => {
  it('labels a conversation by its first user request', () => {
    expect(
      getConversationPromptSummary(
        conversation([
          {
            request: {
              type: 'user',
              content: '  Make a blue bracket\nwith two holes  ',
            },
            responses: [],
            deltasAggregated: '',
          },
          {
            request: { type: 'user', content: 'Change it to 9 mm' },
            responses: [],
            deltasAggregated: '',
          },
        ])
      )
    ).toBe('Make a blue bracket')
  })

  it('shows an empty conversation as idle', () => {
    expect(getConversationStatus(conversation([]))).toBe('idle')
  })

  it('shows a submitted prompt as working until its final message arrives', () => {
    const request = { type: 'user', content: 'Make a bracket' } as const
    const previous = {
      request,
      responses: [{ end_of_stream: { whole_response: 'Done' } }],
      deltasAggregated: '',
    }
    const current = { request, responses: [], deltasAggregated: '' }
    expect(getConversationStatus(conversation([previous, current]))).toBe(
      'working'
    )
  })

  it('uses the last server message when an earlier message had completed', () => {
    const exchange = {
      responses: [
        { end_of_stream: { whole_response: 'Done' } },
        { info: { text: 'Continuing work' } },
      ],
      deltasAggregated: '',
    }
    expect(getConversationStatus(conversation([exchange]))).toBe('working')
  })

  it('shows a final answer as complete', () => {
    expect(
      getConversationStatus(
        conversation([
          {
            responses: [{ end_of_stream: { whole_response: 'Done' } }],
            deltasAggregated: '',
          },
        ])
      )
    ).toBe('complete')
  })

  it('marks an assistant question as waiting for a reply', () => {
    expect(
      getConversationStatus(
        conversation([
          {
            responses: [
              {
                end_of_stream: {
                  whole_response: 'Should this be 9 mm or 10 mm?',
                },
              },
            ],
            deltasAggregated: '',
          },
        ])
      )
    ).toBe('question')
  })

  it('keeps a question visible when choices follow it', () => {
    expect(
      getConversationStatus(
        conversation([
          {
            responses: [
              {
                end_of_stream: {
                  whole_response: 'Which size should I use?\n- 9 mm\n- 10 mm',
                },
              },
            ],
            deltasAggregated: '',
          },
        ])
      )
    ).toBe('question')
  })

  it('shows a final error as failed even after an earlier answer', () => {
    expect(
      getConversationStatus(
        conversation([
          {
            responses: [{ end_of_stream: { whole_response: 'Done' } }],
            deltasAggregated: '',
          },
          {
            responses: [{ error: { detail: 'Project unavailable' } }],
            deltasAggregated: '',
          },
        ])
      )
    ).toBe('error')
  })
})
