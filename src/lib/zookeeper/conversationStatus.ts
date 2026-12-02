import type { Conversation } from '@src/lib/zookeeper/zookeeperManagerMachine'

export type ConversationStatus = 'idle' | 'working' | 'complete' | 'error'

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
    return 'complete'
  }
  return 'working'
}
