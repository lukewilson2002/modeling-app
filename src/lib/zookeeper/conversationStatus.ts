import type { Conversation } from '@src/lib/zookeeper/zookeeperManagerMachine'

export type ConversationStatus =
  | 'idle'
  | 'working'
  | 'complete'
  | 'question'
  | 'error'

export function getConversationPromptSummary(
  conversation: Conversation
): string | undefined {
  for (const exchange of conversation.exchanges) {
    const request = exchange.request
    if (request?.type !== 'user') continue
    const firstLine = request.content
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean)
    if (firstLine) return firstLine
  }
  return undefined
}

export function getLatestConversationQuestion(
  conversation: Conversation
): string | undefined {
  const lastMessage = conversation.exchanges.at(-1)?.responses.at(-1)
  if (!lastMessage || !('end_of_stream' in lastMessage)) {
    return undefined
  }
  const response = lastMessage.end_of_stream.whole_response?.trim()
  return response?.split('\n').some((line) => line.trimEnd().endsWith('?'))
    ? response
    : undefined
}

export function getConversationStatus(
  conversation: Conversation
): ConversationStatus {
  const lastExchange = conversation.exchanges.at(-1)
  if (!lastExchange) {
    return 'idle'
  }

  const lastMessage = lastExchange.responses.at(-1)
  if (!lastMessage) {
    return 'working'
  }
  if ('error' in lastMessage) {
    return 'error'
  }
  if ('end_of_stream' in lastMessage) {
    return getLatestConversationQuestion(conversation) ? 'question' : 'complete'
  }
  return 'working'
}
