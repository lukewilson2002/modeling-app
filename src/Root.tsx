import { useSignals } from '@preact/signals-react/runtime'
import { AppStateProvider } from '@src/AppState'
import { Auth } from '@src/Auth'
import { OpenInDesktopAppHandler } from '@src/components/OpenInDesktopAppHandler'
import { RouteProvider } from '@src/components/RouteProvider'
import { useApp } from '@src/lib/boot'
import { appShellRailsFacet } from '@src/registry/contracts/appShell'
import { routerService } from '@src/registry/contracts/router'
import { RouterServiceSync } from '@src/registry/extensions/router/RouterServiceSync'
import { Outlet } from 'react-router-dom'

// Root component will live for the entire applications runtime
// This is a great place to add polling code.
function RootLayout() {
  useSignals()
  const app = useApp()
  const router = app.registry.required(routerService)
  const rails = app.registry.observe(appShellRailsFacet).value
  return (
    <>
      <RouterServiceSync router={router} />
      <OpenInDesktopAppHandler>
        <RouteProvider>
          <Auth>
            <AppStateProvider>
              <div className="relative h-screen w-screen overflow-hidden">
                <Outlet />
                {rails
                  .filter((rail) => rail.side === 'start')
                  .map(({ id, Component, WorkspaceComponent }) => (
                    <div key={id} className="absolute bottom-8 left-0 top-10 z-20 flex max-w-full">
                      <Component />
                      {WorkspaceComponent && (
                        <main aria-label="Conversation workspace" className="h-full min-w-0">
                          <WorkspaceComponent />
                        </main>
                      )}
                    </div>
                  ))}
                {rails
                  .filter((rail) => rail.side === 'end')
                  .map(({ id, Component }) => (
                    <div
                      key={id}
                      className="absolute bottom-8 right-0 top-10 z-20"
                    >
                      <Component />
                    </div>
                  ))}
              </div>
            </AppStateProvider>
          </Auth>
        </RouteProvider>
      </OpenInDesktopAppHandler>
    </>
  )
}

export default RootLayout
