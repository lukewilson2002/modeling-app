import { ProjectWriteLocks } from '@src/lib/zookeeper/projectWriteLocks'
import { describe, expect, it } from 'vitest'

describe('project conversation write locks', () => {
  it('lets conversations write to different projects independently', () => {
    const locks = new ProjectWriteLocks()
    expect(
      locks.acquire('local:project-a', 'conversation-a')
    ).not.toBeInstanceOf(Error)
    expect(
      locks.acquire('local:project-b', 'conversation-b')
    ).not.toBeInstanceOf(Error)
  })

  it('prevents a second conversation from writing to the same project', () => {
    const locks = new ProjectWriteLocks()
    const first = locks.acquire('local:project-a', 'conversation-a')
    expect(first).not.toBeInstanceOf(Error)
    expect(locks.acquire('local:project-a', 'conversation-b')).toBeInstanceOf(
      Error
    )
  })

  it('keeps a reconnecting conversation locked until every lease is released', () => {
    const locks = new ProjectWriteLocks()
    const first = locks.acquire('cloud:project-a', 'conversation-a')
    const reconnect = locks.acquire('cloud:project-a', 'conversation-a')
    if (first instanceof Error || reconnect instanceof Error) {
      throw new Error('Expected both leases to be granted')
    }

    first.release()
    expect(locks.acquire('cloud:project-a', 'conversation-b')).toBeInstanceOf(
      Error
    )
    reconnect.release()
    expect(
      locks.acquire('cloud:project-a', 'conversation-b')
    ).not.toBeInstanceOf(Error)
  })

  it('does not release a later owner when an old lease is released again', () => {
    const locks = new ProjectWriteLocks()
    const first = locks.acquire('local:project-a', 'conversation-a')
    if (first instanceof Error) {
      throw first
    }
    first.release()
    const second = locks.acquire('local:project-a', 'conversation-b')
    if (second instanceof Error) {
      throw second
    }

    first.release()
    expect(locks.acquire('local:project-a', 'conversation-c')).toBeInstanceOf(
      Error
    )
  })
})
