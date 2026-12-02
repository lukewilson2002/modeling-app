export interface ProjectWriteLease {
  release(): void
}

export class ProjectWriteLocks {
  private readonly waiters = new Map<string, Set<() => void>>()
  private readonly owners = new Map<
    string,
    { conversationId: string; leaseCount: number }
  >()

  whenAvailable(projectId: string): Promise<void> {
    if (!this.owners.has(projectId)) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const waiters = this.waiters.get(projectId) ?? new Set()
      waiters.add(resolve)
      this.waiters.set(projectId, waiters)
    })
  }

  acquire(
    projectId: string,
    conversationId: string
  ): ProjectWriteLease | Error {
    const current = this.owners.get(projectId)
    if (current && current.conversationId !== conversationId) {
      return new Error('Another conversation is writing to this project.')
    }

    const owner = current ?? { conversationId, leaseCount: 0 }
    owner.leaseCount += 1
    this.owners.set(projectId, owner)
    let released = false
    return {
      release: () => {
        if (released) {
          return
        }
        released = true
        if (this.owners.get(projectId) !== owner) {
          return
        }
        owner.leaseCount -= 1
        if (owner.leaseCount === 0) {
          this.owners.delete(projectId)
          const waiters = this.waiters.get(projectId)
          this.waiters.delete(projectId)
          for (const wake of waiters ?? []) {
            wake()
          }
        }
      },
    }
  }
}
