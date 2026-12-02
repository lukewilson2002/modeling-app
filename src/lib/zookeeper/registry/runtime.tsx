import {
  computed,
  effect,
  type ReadonlySignal,
  signal,
} from '@preact/signals-core'
import env, { getEnvironmentNameFromEnv } from '@src/env'
import type { KclManager } from '@src/lang/KclManager'
import type { BillingRegistryService } from '@src/lib/billing'
import type { ZDSProject } from '@src/lib/projectSession'
import type {
  ZookeeperSessionController,
  ZookeeperSessionControllerDependencies,
} from '@src/lib/zookeeper/registry/controller'
import { makeProjectZookeeperConversationStore } from '@src/lib/zookeeper/zookeeperConversationStore'
import {
  ProjectWriteLocks,
  type ProjectWriteLease,
} from '@src/lib/zookeeper/projectWriteLocks'
import { appShellRailsFacet } from '@src/registry/contracts/appShell'
import {
  observations as authObservations,
  type AuthRegistryService,
} from '@src/registry/contracts/auth'

import {
  observations as fileOperationsObservations,
  type FileOperationsRegistryService,
  type ProjectOperationsService,
} from '@src/registry/contracts/fileOperations'
import {
  observations as projectSessionObservations,
  type ProjectSessionService,
} from '@src/registry/contracts/projectSession'
import {
  observations as settingsObservations,
  type SettingsRegistryService,
} from '@src/registry/contracts/settings'
import { factory as defineFactory, contribute, type Factory } from 'plankton'
import { lazy, Suspense } from 'react'
import { observations as billingObservations } from '@src/lib/billing/registry/contract'
const ZookeeperAppRail = lazy(async () => {
  const { ZookeeperAppRail } = await import(
    '@src/lib/zookeeper/components/ZookeeperAppRail'
  )
  return { default: ZookeeperAppRail }
})
const ZookeeperWorkspace = lazy(async () => {
  const { ZookeeperWorkspace } = await import(
    '@src/lib/zookeeper/components/ZookeeperAppRail'
  )
  return { default: ZookeeperWorkspace }
})
type ZookeeperRuntimeServices = {
  auth: ReadonlySignal<AuthRegistryService | undefined>
  billing: ReadonlySignal<BillingRegistryService | undefined>
  fileOperations: ReadonlySignal<FileOperationsRegistryService | undefined>
  projectSession: ReadonlySignal<ProjectSessionService | undefined>
  settings: ReadonlySignal<SettingsRegistryService | undefined>
  projectOperations: ReadonlySignal<ProjectOperationsService | undefined>
}
type ZookeeperSessionControllerModule = {
  createZookeeperSessionController: (
    deps: ZookeeperSessionControllerDependencies
  ) => ZookeeperSessionController
}
type ZookeeperActivation = {
  apiToken: string
  controller?: ZookeeperSessionController
  defaultFile: string
  kclManager: KclManager
  project: ReadonlySignal<ZDSProject | undefined>
  projectId: string | undefined
  projectName: string
  projectPath: string
  rebindTarget?: KclManager
  writeLease: ProjectWriteLease
}
export type ZookeeperSessionEntry = {
  controller: ZookeeperSessionController
  defaultFile: string
  projectName: string
  projectPath: string
}
const loadZookeeperSessionController = () =>
  import('@src/lib/zookeeper/registry/controller')
const CONTROLLER_LOAD_RETRY_DELAY_MS = 1_000
const pendingSessionDisposals = new Map<string, Promise<void>>()
const pendingEditorDisposals = new WeakMap<KclManager, Promise<void>>()
const projectWriteLocks = new ProjectWriteLocks()
function trackSessionDisposal(
  projectPath: string,
  kclManager: KclManager,
  disposal: Promise<void>
) {
  pendingSessionDisposals.set(projectPath, disposal)
  pendingEditorDisposals.set(kclManager, disposal)
  const finish = () => {
    if (pendingSessionDisposals.get(projectPath) === disposal) {
      pendingSessionDisposals.delete(projectPath)
    }
    if (pendingEditorDisposals.get(kclManager) === disposal) {
      pendingEditorDisposals.delete(kclManager)
    }
  }
  void disposal.then(finish, (error: unknown) => {
    console.error('Failed to finish stopping the Zookeeper session.', error)
    finish()
  })
}
async function waitForDisposals(disposals: readonly Promise<void>[]) {
  const failures = (await Promise.allSettled(disposals)).flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length === 1) {
    return Promise.reject(failures[0])
  }
  if (failures.length > 1) {
    return Promise.reject(
      new AggregateError(
        failures,
        'One or more Zookeeper sessions failed to stop.'
      )
    )
  }
}
export function createZookeeperRuntime(
  services: ZookeeperRuntimeServices,
  loadController: () => Promise<ZookeeperSessionControllerModule> = loadZookeeperSessionController
) {
  const session = signal<ZookeeperSessionController | undefined>(undefined)
  const sessions = signal<readonly ZookeeperSessionEntry[]>([])
  const currentZdsProject = computed(
    () => services.projectSession.value?.project.value
  )
  const currentProject = computed(
    () => currentZdsProject.value?.projectIORefSignal?.value
  )
  let activation: ZookeeperActivation | undefined
  const activations = new Map<string, ZookeeperActivation>()
  let disposed = false
  let stopObserver: (() => void) | undefined
  let waitingForDisposal: Promise<void> | undefined
  let waitingForWriteLock: Promise<void> | undefined
  let controllerLoadRetry: ReturnType<typeof setTimeout> | undefined
  let runtimeDisposal: Promise<void> | undefined
  const controllerDisposals = new Set<Promise<void>>()
  const disposeController = (
    controller: ZookeeperSessionController,
    projectPath: string,
    kclManager: KclManager,
    writeLease: ProjectWriteLease
  ) => {
    const disposal = controller.dispose().finally(() => writeLease.release())
    controllerDisposals.add(disposal)
    trackSessionDisposal(projectPath, kclManager, disposal)
    const finish = () => controllerDisposals.delete(disposal)
    void disposal.then(finish, finish)
  }
  const scheduleControllerLoadRetry = () => {
    if (controllerLoadRetry !== undefined) {
      return
    }
    controllerLoadRetry = setTimeout(() => {
      controllerLoadRetry = undefined
      reconcile()
    }, CONTROLLER_LOAD_RETRY_DELAY_MS)
  }
  const publishSessions = () => {
    sessions.value = [...activations.values()].flatMap((entry) =>
      entry.controller
        ? [
            {
              projectPath: entry.projectPath,
              projectName: entry.projectName,
              defaultFile: entry.defaultFile,
              controller: entry.controller,
            },
          ]
        : []
    )
  }
  const park = () => {
    activation = undefined
    session.value = undefined
  }
  const deactivate = (previous: ZookeeperActivation) => {
    if (activation === previous) {
      park()
    }
    if (activations.get(previous.projectPath) !== previous) {
      return
    }
    activations.delete(previous.projectPath)
    publishSessions()
    if (previous.controller) {
      disposeController(
        previous.controller,
        previous.projectPath,
        previous.kclManager,
        previous.writeLease
      )
    } else {
      previous.writeLease.release()
    }
  }
  const deactivateAll = () => {
    for (const entry of [...activations.values()]) {
      deactivate(entry)
    }
  }
  const rebind = (entry: ZookeeperActivation, kclManager: KclManager) => {
    activation = entry
    session.value = entry.controller
    if (!entry.controller || entry.rebindTarget === kclManager) {
      return
    }
    entry.rebindTarget = kclManager
    void entry.controller
      .rebindEditor(kclManager)
      .then(() => {
        if (disposed || activations.get(entry.projectPath) !== entry) {
          return
        }
        entry.kclManager = kclManager
        entry.rebindTarget = undefined
        reconcile()
      })
      .catch((error: unknown) => {
        if (activations.get(entry.projectPath) === entry) {
          entry.rebindTarget = undefined
          console.error('Failed to rebind the Zookeeper editor.', error)
        }
      })
  }
  const waitForSessionDisposal = (
    projectPath: string,
    kclManager: KclManager | null | undefined
  ) => {
    const disposal =
      pendingSessionDisposals.get(projectPath) ??
      (kclManager ? pendingEditorDisposals.get(kclManager) : undefined)
    if (!disposal) {
      waitingForDisposal = undefined
      return false
    }
    if (waitingForDisposal !== disposal) {
      waitingForDisposal = disposal
      const finishWaiting = () => {
        if (waitingForDisposal === disposal) {
          waitingForDisposal = undefined
          reconcile()
        }
      }
      void disposal.then(finishWaiting, finishWaiting)
    }
    return true
  }
  const reconcile = () => {
    if (disposed) {
      return
    }
    const auth = services.auth.value
    const billing = services.billing.value
    const fileOperations = services.fileOperations.value
    const settings = services.settings.value
    const projectOperations = services.projectOperations.value
    const projectSession = services.projectSession.value
    const project = currentZdsProject.value
    const projectRef = project?.projectIORefSignal?.value
    const projectPath = projectRef?.path
    const settingsProjectPath =
      settings?.actor.getSnapshot().context.currentProject?.path
    const settingsProjectId = settings?.current.value.meta.id.current
    const settingsMatchProject = settingsProjectPath === projectPath
    // Settings can lead the project signal during navigation, while folder
    // metadata can lag. Keep an active session stable until their paths agree.
    const projectId = settingsMatchProject
      ? settingsProjectId
      : activation?.projectPath === projectPath
        ? activation?.projectId
        : undefined
    const kclManager = project?.executingEditor?.value
    const executingFile = project?.executingFileEntry?.value
    const editorReady =
      kclManager !== null &&
      kclManager !== undefined &&
      Boolean(executingFile?.path) &&
      kclManager.path === executingFile?.path
    const apiToken = auth?.token.value ?? ''
    const isLoggedIn = auth?.isLoggedIn.value ?? false
    if (!isLoggedIn) {
      deactivateAll()
      return
    }
    for (const entry of activations.values()) {
      if (entry.apiToken !== apiToken) {
        entry.apiToken = apiToken
        entry.controller?.updateAuthToken(apiToken)
      }
    }
    if (
      activation &&
      activation.projectPath === projectPath &&
      activation.projectId === projectId &&
      kclManager &&
      editorReady &&
      activation.kclManager !== kclManager &&
      activation.controller
    ) {
      rebind(activation, kclManager)
      return
    }
    if (
      activation &&
      (activation.projectPath !== projectPath ||
        activation.projectId !== projectId ||
        (kclManager !== null &&
          kclManager !== undefined &&
          activation.kclManager !== kclManager))
    ) {
      if (
        activation.projectPath !== projectPath &&
        activation.kclManager !== kclManager
      ) {
        park()
      } else {
        deactivate(activation)
      }
    }
    const currentActivation = activation
    if (
      currentActivation &&
      currentActivation.projectPath === projectPath &&
      currentActivation.projectId === projectId
    ) {
      return
    }
    if (projectPath && waitForSessionDisposal(projectPath, kclManager)) {
      return
    }
    if (
      !projectPath ||
      !kclManager ||
      !editorReady ||
      !settingsMatchProject ||
      !apiToken.trim() ||
      !billing ||
      !fileOperations ||
      !projectOperations ||
      !projectSession
    ) {
      return
    }
    const previous = activations.get(projectPath)
    if (previous) {
      if (previous.projectId === projectId) {
        if (previous.kclManager !== kclManager && previous.controller) {
          rebind(previous, kclManager)
        } else {
          activation = previous
          session.value = previous.controller
        }
        return
      }
      deactivate(previous)
      if (waitForSessionDisposal(projectPath, kclManager)) {
        return
      }
    }
    const writeLease = projectWriteLocks.acquire(
      projectPath,
      crypto.randomUUID()
    )
    if (writeLease instanceof Error) {
      if (!waitingForWriteLock) {
        waitingForWriteLock = projectWriteLocks.whenAvailable(projectPath)
        void waitingForWriteLock.then(() => {
          waitingForWriteLock = undefined
          reconcile()
        })
      }
      return
    }
    const next: ZookeeperActivation = {
      apiToken,
      defaultFile: projectRef.default_file,
      kclManager,
      project: currentZdsProject,
      projectId,
      projectName: projectRef.title?.trim() || projectRef.name,
      projectPath,
      writeLease,
    }
    activation = next
    activations.set(projectPath, next)
    void loadController()
      .then(({ createZookeeperSessionController }) => {
        if (disposed || activations.get(projectPath) !== next) {
          return
        }
        const controller = createZookeeperSessionController({
          apiToken: next.apiToken,
          billing,
          conversationStore: makeProjectZookeeperConversationStore(
            fileOperations,
            next.projectPath,
            getEnvironmentNameFromEnv(env())
          ),
          fileOperations,
          kclManager: next.kclManager,
          project: next.project,
          projectId: next.projectId,
          projectPath: next.projectPath,
          projectOperations,
          session: projectSession,
        })
        if (disposed || activations.get(projectPath) !== next) {
          disposeController(
            controller,
            next.projectPath,
            next.kclManager,
            next.writeLease
          )
          return
        }
        next.controller = controller
        publishSessions()
        if (activation === next) {
          session.value = controller
        }
      })
      .catch((error: unknown) => {
        if (disposed || activations.get(projectPath) !== next) {
          return
        }
        deactivate(next)
        console.error('Failed to start the Zookeeper session.', error)
        scheduleControllerLoadRetry()
      })
  }
  const observe = () => {
    if (disposed || stopObserver) {
      return
    }
    stopObserver = effect(reconcile)
  }

  return {
    currentProject,
    session,
    sessions,
    start: observe,
    dispose() {
      if (runtimeDisposal) {
        return runtimeDisposal
      }
      disposed = true
      stopObserver?.()
      clearTimeout(controllerLoadRetry)
      deactivateAll()
      runtimeDisposal = waitForDisposals([
        ...controllerDisposals,
        ...(waitingForDisposal ? [waitingForDisposal] : []),
      ])
      return runtimeDisposal
    },
  }
}
export const zookeeperRuntimeRegistryItem: Factory = defineFactory({
  dependencies: {
    auth: authObservations,
    billing: billingObservations,
    fileOperations: fileOperationsObservations,
    projectSession: projectSessionObservations,
    settings: settingsObservations,
  },
  key: 'zookeeper.runtime',
  create: ({
    auth: authInputs,
    billing: billingInputs,
    fileOperations: fileOperationsInputs,
    projectSession: projectSessionInputs,
    settings: settingsInputs,
  }) => {
    const runtime = createZookeeperRuntime({
      auth: computed(() => authInputs.authService.current.value),
      billing: computed(() => billingInputs.billingService.current.value),
      fileOperations: computed(
        () => fileOperationsInputs.fileOperationsService.current.value
      ),
      projectSession: computed(
        () => projectSessionInputs.projectSession.current.value
      ),
      settings: computed(() => settingsInputs.settingsService.current.value),
      projectOperations: computed(
        () => fileOperationsInputs.projectOperationsService.current.value
      ),
    })
    const railOpen = signal(false)
    const selectedConversationKey = signal<string | undefined>(undefined)
    const AppRail = () => (
      <Suspense fallback={null}>
        <ZookeeperAppRail
          session={runtime.session}
          sessions={runtime.sessions}
          open={railOpen}
          selectedKey={selectedConversationKey}
        />
      </Suspense>
    )
    const Workspace = () => (
      <Suspense fallback={null}>
        <ZookeeperWorkspace
          session={runtime.session}
          sessions={runtime.sessions}
          open={railOpen}
          selectedKey={selectedConversationKey}
        />
      </Suspense>
    )
    return {
      start: () => runtime.start(),
      items: [
        contribute(appShellRailsFacet, () => ({
          id: 'zookeeper',
          side: 'start' as const,
          Component: AppRail,
          WorkspaceComponent: Workspace,
          open: () => {
            railOpen.value = true
          },
          close: () => {
            railOpen.value = false
          },
        })),
      ],
      dispose: () => runtime.dispose(),
    }
  },
})
