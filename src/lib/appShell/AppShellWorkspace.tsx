import { useSignals } from '@preact/signals-react/runtime'
import { useApp } from '@src/lib/boot'
import { appShellRailsFacet } from '@src/registry/contracts/appShell'
import type { ReactNode } from 'react'

export function AppShellWorkspace({ children }: { children: ReactNode }) {
  useSignals()
  const rails = useApp().registry.observe(appShellRailsFacet).value
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {rails
        .filter((rail) => rail.side === 'start')
        .map(({ id, Component, WorkspaceComponent }) => (
          <div key={id} className="relative z-20 flex min-w-0 shrink-0">
            <Component />
            {WorkspaceComponent && (
              <main
                aria-label="Conversation workspace"
                className="flex min-h-0 min-w-0"
              >
                <WorkspaceComponent />
              </main>
            )}
          </div>
        ))}
      <div className="relative flex min-h-0 min-w-0 flex-1">{children}</div>
      {rails
        .filter((rail) => rail.side === 'end')
        .map(({ id, Component }) => (
          <div key={id} className="relative z-20 flex shrink-0">
            <Component />
          </div>
        ))}
    </div>
  )
}
