import {
  effect,
  type ReadonlySignal,
  signal,
  untracked,
} from '@preact/signals-core'
import type { KclManager } from '@src/lang/KclManager'
import { type ZDSProject } from '@src/lib/projectSession'
import { BillingTransition } from '@src/lib/billing'
import type { BillingRegistryService } from '@src/lib/billing/registry/contract'
import { getParentAbsolutePath } from '@src/lib/paths'
import type { Project } from '@src/lib/project'
import { reportRejection, trap } from '@src/lib/trap'
import { ZookeeperEditPatchHistory } from '@src/lib/zookeeper/registry/legacy/ZookeeperEditPatchHistory'
import {
  getConversationStatus,
  getConversationPromptSummary,
  getLatestConversationQuestion,
  type ConversationStatus,
} from '@src/lib/zookeeper/conversationStatus'
import { ZookeeperFileRequestProcessor } from '@src/lib/zookeeper/registry/legacy/ZookeeperFileRequestProcessor'
import type { ZookeeperConversationStore } from '@src/lib/zookeeper/zookeeperConversationStore'
import {
  createZookeeperManagerActor,
  hasBeenInterruptedOnLast,
  type MlCopilotModeId,
  stopZookeeperManagerActor,
  type ZookeeperManagerActor,
  ZookeeperManagerStates,
  ZookeeperManagerTransitions,
} from '@src/lib/zookeeper/zookeeperManagerMachine'
import { activeFileRelativeToProject } from '@src/lib/zookeeper/zookeeperPromptRequest'
import { zookeeperPromptRunningSignal } from '@src/lib/zookeeper/zookeeperPromptState'
import { collectProjectFiles } from '@src/lib/projectSession/projectFiles'
import { S } from '@src/machines/utils'
import type { ProjectOperationsService } from '@src/lib/projectSession/projectOperations'
import type { ProjectSessionService } from '@src/registry/contracts/projectSession'
import type { FileOperationsRegistryService } from '@src/registry/contracts/fileOperations'

import type { CloudProjectToolChange } from '@src/lib/zookeeper/cloudProjectTools'
import toast from 'react-hot-toast'
import { NIL as uuidNIL } from 'uuid'
import type { SnapshotFrom, Subscription } from 'xstate'

export interface ZookeeperSessionControllerDependencies {
  apiToken: string
  billing: BillingRegistryService
  conversationStore: ZookeeperConversationStore
  fileOperations: FileOperationsRegistryService
  kclManager: KclManager
  project: ReadonlySignal<ZDSProject | undefined>
  projectId: string | undefined
  projectPath: string
  session: Pick<
    ProjectSessionService,
    'refreshProject' | 'openFile' | 'storageFor'
  >
  projectOperations: Pick<ProjectOperationsService, 'applyEdits'>
}

export interface QueuedMessage {
  id: string
  text: string
  mode?: MlCopilotModeId
  attachments: File[]
}

export interface ZookeeperSessionController {
  readonly actor: ZookeeperManagerActor
  readonly conversationIds: ReadonlySignal<readonly string[]>
  readonly currentConversationId: ReadonlySignal<string | undefined>
  readonly currentStatus: ReadonlySignal<ConversationStatus>
  readonly currentQuestion: ReadonlySignal<string | undefined>
  readonly conversationStatuses: ReadonlySignal<
    ReadonlyMap<string, ConversationStatus>
  >
  readonly conversationQuestions: ReadonlySignal<ReadonlyMap<string, string>>
  readonly conversationSummaries: ReadonlySignal<ReadonlyMap<string, string>>
  readonly isClearingChat: ReadonlySignal<boolean>
  readonly isResumingInterruptedTurn: ReadonlySignal<boolean>
  readonly projectPath: string
  readonly queue: ReadonlySignal<readonly QueuedMessage[]>
  readonly showManualConnect: ReadonlySignal<boolean>
  cancel(): void
  checkBillingAccess(): void
  clearConversation(): Promise<void>
  startConversation(): Promise<void>
  openConversation(conversationId: string): Promise<void>
  dispose(): Promise<void>
  reconnect(): void
  rebindEditor(kclManager: KclManager): Promise<void>
  removeQueued(id: string): void
  resumeInterruptedTurn(): void
  sendOrQueue(
    prompt: string,
    mode: MlCopilotModeId | undefined,
    attachments: File[]
  ): void
  steer(id: string): void
  updateAuthToken(apiToken: string): void
}

type ZookeeperSnapshot = SnapshotFrom<ZookeeperManagerActor>
const runningByBilling = new Map<
  BillingRegistryService,
  Set<SessionController>
>()

function setPromptRunning(
  controller: SessionController,
  billing: BillingRegistryService,
  apiToken: string,
  running: boolean
) {
  const active = runningByBilling.get(billing) ?? new Set<SessionController>()
  const wasRunning = active.size > 0
  if (running) {
    active.add(controller)
    runningByBilling.set(billing, active)
  } else {
    active.delete(controller)
    if (active.size === 0) {
      runningByBilling.delete(billing)
    }
  }
  const isRunning = active.size > 0
  zookeeperPromptRunningSignal.value = runningByBilling.size > 0
  if (!wasRunning && isRunning) {
    billing.send({ type: BillingTransition.UsageStarted })
  } else if (wasRunning && !isRunning) {
    billing.send({ type: BillingTransition.UsageEnded })
    billing.send({ type: BillingTransition.Update, apiToken })
  }
}

class SessionController implements ZookeeperSessionController {
  readonly actor: ZookeeperManagerActor
  readonly projectPath: string

  private readonly conversationIdsSignal = signal<readonly string[]>([])
  readonly conversationIds: ReadonlySignal<readonly string[]> =
    this.conversationIdsSignal
  private readonly currentConversationIdSignal = signal<string | undefined>(
    undefined
  )
  readonly currentConversationId: ReadonlySignal<string | undefined> =
    this.currentConversationIdSignal
  private readonly currentStatusSignal = signal<ConversationStatus>('idle')
  readonly currentStatus: ReadonlySignal<ConversationStatus> =
    this.currentStatusSignal
  private readonly currentQuestionSignal = signal<string | undefined>(undefined)
  readonly currentQuestion: ReadonlySignal<string | undefined> =
    this.currentQuestionSignal
  private readonly conversationStatusesSignal = signal<
    ReadonlyMap<string, ConversationStatus>
  >(new Map())
  readonly conversationStatuses: ReadonlySignal<
    ReadonlyMap<string, ConversationStatus>
  > = this.conversationStatusesSignal
  private readonly conversationQuestionsSignal = signal<
    ReadonlyMap<string, string>
  >(new Map())
  readonly conversationQuestions: ReadonlySignal<ReadonlyMap<string, string>> =
    this.conversationQuestionsSignal
  private readonly conversationSummariesSignal = signal<
    ReadonlyMap<string, string>
  >(new Map())
  readonly conversationSummaries: ReadonlySignal<ReadonlyMap<string, string>> =
    this.conversationSummariesSignal

  private readonly queueSignal = signal<QueuedMessage[]>([])
  readonly queue: ReadonlySignal<readonly QueuedMessage[]> = this.queueSignal

  private readonly isClearingChatSignal = signal(false)
  readonly isClearingChat: ReadonlySignal<boolean> = this.isClearingChatSignal

  private readonly isResumingInterruptedTurnSignal = signal(false)
  readonly isResumingInterruptedTurn: ReadonlySignal<boolean> =
    this.isResumingInterruptedTurnSignal

  private readonly showManualConnectSignal = signal(
    typeof navigator !== 'undefined' && navigator.onLine === false
  )
  readonly showManualConnect: ReadonlySignal<boolean> =
    this.showManualConnectSignal

  private apiToken: string
  private active = true
  private readonly projectId: string | undefined
  private projectReference: Project | undefined
  private actorSubscription: Subscription | undefined
  private clearSubscription: Subscription | undefined
  private clearOperationGeneration = 0
  private continueCheckInFlight = false
  private continueCheckGeneration = 0
  private disposal: Promise<void> | undefined
  private activeSubmission: { messageId: string } | undefined
  private lastSavedConversationId: string | undefined
  private lookupLoaded = false
  private readonly persistenceOperations = new Set<Promise<void>>()
  private reconnectAfterLookup = false
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private autoResumeAfterDisconnect = false
  private autoResumeAttemptedForTurn = false
  private resumeInterruptedTurnPending = false
  private userStoppedTurn = false
  private savedConversationId: string | undefined
  private readonly savingConversationIds = new Set<string>()
  private readonly savingSummaries = new Map<string, string>()
  private steeredId: string | null = null
  private stopProjectEffect: (() => void) | undefined
  private stopFileWriteProgressEffect: (() => void) | undefined
  private finishRebindWait: (() => void) | undefined
  private rebindInFlight: Promise<void> | undefined
  private readonly fileWriteToastId =
    `zookeeper-file-write:${crypto.randomUUID()}`
  private wasPromptRunning = false

  private cloudRefreshQueue: Promise<void> = Promise.resolve()
  private pendingCloudRefreshes = 0
  private cloudChangeGeneration = 0
  private lastCloudChange?: CloudProjectToolChange
  private readonly cloudToolCalls = new Set<string>()

  private legacyHistory: ZookeeperEditPatchHistory
  private legacyFileRequestProcessor: ZookeeperFileRequestProcessor

  constructor(private readonly deps: ZookeeperSessionControllerDependencies) {
    this.apiToken = deps.apiToken
    this.projectId = deps.projectId
    this.projectPath = deps.projectPath
    this.projectReference = deps.project.value?.projectIORefSignal.value
    this.actor = createZookeeperManagerActor(deps.apiToken)
    this.legacyHistory = new ZookeeperEditPatchHistory(
      deps.kclManager,
      deps.fileOperations
    )
    this.legacyFileRequestProcessor = this.createFileRequestProcessor()
    this.startFileWriteProgressEffect()

    this.actorSubscription = this.actor.subscribe((snapshot) => {
      this.handleSnapshot(snapshot)
    })

    if (typeof window !== 'undefined') {
      window.addEventListener('offline', this.handleOffline)
      window.addEventListener('online', this.handleOnline)
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.actor.send({ type: ZookeeperManagerTransitions.NetworkOffline })
    }

    this.loadConversationId()

    this.stopProjectEffect = effect(() => {
      const project = this.getZdsProject()
      const editor = project?.executingEditor.value
      const executingFilePath = project?.executingFileEntry.value.path
      const isReady =
        editor === deps.kclManager && executingFilePath === deps.kclManager.path

      if (!isReady) {
        return
      }

      untracked(() => {
        const snapshot = this.actor.getSnapshot()
        this.continueCheck(snapshot, this.resumeInterruptedTurnPending)
        this.flushQueue(snapshot)
      })
    })

    this.handleSnapshot(this.actor.getSnapshot())
  }

  private createFileRequestProcessor(initialLastMessageId?: number) {
    const deps = this.deps
    return new ZookeeperFileRequestProcessor({
      initialLastMessageId,
      getProject: () => this.getProject(),
      history: this.legacyHistory,
      isEditorCurrent: () => {
        const project = this.getZdsProject()
        const editor = project?.executingEditor.value
        return (
          project !== undefined &&
          (editor === deps.kclManager ||
            (this.active && (editor === null || editor === undefined)))
        )
      },
      isBackground: () => this.getReadyZdsProject() === undefined,
      isSessionCurrent: () => this.active,
      kclManager: deps.kclManager,
      session: deps.session,
      projectOperations: deps.projectOperations,
      onQueueIdle: () => {
        const snapshot = this.actor.getSnapshot()
        this.continueCheck(snapshot, this.resumeInterruptedTurnPending)
        this.flushQueue(snapshot)
      },
      onEditApplied: (response) => {
        this.actor.send({
          type: ZookeeperManagerTransitions.EditApplied,
          response,
        })
      },
    })
  }

  private startFileWriteProgressEffect() {
    this.stopFileWriteProgressEffect = effect(() => {
      const progress = this.legacyFileRequestProcessor.fileWriteProgress.value
      if (!progress) {
        toast.dismiss(this.fileWriteToastId)
        return
      }
      toast.loading(
        progress.total > 0
          ? `${progress.written} of ${progress.total} files written`
          : 'Updating project files...',
        { id: this.fileWriteToastId, position: 'bottom-center' }
      )
    })
  }

  updateAuthToken(apiToken: string) {
    if (!this.active || this.apiToken === apiToken) {
      return
    }
    this.apiToken = apiToken
    this.actor.send({
      type: ZookeeperManagerTransitions.AuthTokenChanged,
      apiToken,
    })
  }

  async rebindEditor(kclManager: KclManager): Promise<void> {
    if (!this.active || this.deps.kclManager === kclManager) {
      return
    }
    if (this.rebindInFlight) {
      await this.rebindInFlight
      return this.rebindEditor(kclManager)
    }

    const rebind = this.performRebind(kclManager)
    this.rebindInFlight = rebind
    try {
      await rebind
    } finally {
      if (this.rebindInFlight === rebind) {
        this.rebindInFlight = undefined
      }
    }
  }

  private async performRebind(kclManager: KclManager): Promise<void> {
    if (this.actor.getSnapshot().context.awaitingResponse) {
      await new Promise<void>((resolve) => {
        let subscription: Subscription | undefined
        let finished = false
        const finish = () => {
          if (finished) {
            return
          }
          finished = true
          subscription?.unsubscribe()
          this.finishRebindWait = undefined
          resolve()
        }
        this.finishRebindWait = finish
        subscription = this.actor.subscribe((snapshot) => {
          if (!this.active || !snapshot.context.awaitingResponse) {
            finish()
          }
        })
        if (finished) {
          subscription.unsubscribe()
        } else if (!this.actor.getSnapshot().context.awaitingResponse) {
          finish()
        }
      })
    }
    if (!this.active) {
      return
    }
    await this.legacyFileRequestProcessor.dispose()
    if (!this.active) {
      return
    }
    this.stopFileWriteProgressEffect?.()
    this.legacyHistory.finishPending()
    this.legacyHistory.dispose()
    this.deps.kclManager = kclManager
    this.projectReference =
      this.getZdsProject()?.projectIORefSignal.value ?? this.projectReference
    this.legacyHistory = new ZookeeperEditPatchHistory(
      kclManager,
      this.deps.fileOperations
    )
    this.legacyFileRequestProcessor = this.createFileRequestProcessor(
      this.actor.getSnapshot().context.lastMessageId
    )
    this.startFileWriteProgressEffect()
    const snapshot = this.actor.getSnapshot()
    this.continueCheck(snapshot, this.resumeInterruptedTurnPending)
    this.flushQueue(snapshot)
  }

  sendOrQueue(
    prompt: string,
    mode: MlCopilotModeId | undefined,
    attachments: File[]
  ) {
    if (!this.active || this.isClearingChatSignal.peek()) {
      return
    }

    const message: QueuedMessage = {
      id: crypto.randomUUID(),
      text: prompt,
      mode,
      attachments,
    }
    this.queueSignal.value = [...this.queueSignal.peek(), message]
    this.flushQueue(this.actor.getSnapshot())
  }

  removeQueued(id: string) {
    if (this.activeSubmission?.messageId === id) {
      this.activeSubmission = undefined
    }
    if (this.steeredId === id) {
      this.steeredId = null
    }
    this.queueSignal.value = this.queueSignal
      .peek()
      .filter((message) => message.id !== id)
    this.flushQueue(this.actor.getSnapshot())
  }

  steer(id: string) {
    if (!this.active) {
      return
    }
    this.stopPendingResume()
    this.steeredId = id
    this.actor.send({ type: ZookeeperManagerTransitions.Interrupt })
  }

  cancel() {
    if (this.active) {
      this.stopPendingResume()
      this.actor.send({ type: ZookeeperManagerTransitions.Cancel })
    }
  }

  private stopPendingResume() {
    this.userStoppedTurn = true
    this.autoResumeAfterDisconnect = false
    this.resumeInterruptedTurnPending = false
    this.isResumingInterruptedTurnSignal.value = false
    this.continueCheckGeneration += 1
    this.continueCheckInFlight = false
  }

  checkBillingAccess() {
    if (!this.active) {
      return
    }
    this.deps.billing.send({
      type: BillingTransition.Update,
      apiToken: this.apiToken,
    })
    this.reconnect()
  }

  reconnect = () => {
    if (!this.active || this.isClearingChatSignal.peek()) {
      return
    }

    this.showManualConnectSignal.value = false
    const snapshot = this.actor.getSnapshot()
    const actorConversationId = snapshot.context.conversationId
    const actorConversationMatchesProject =
      this.projectPath === this.getProject()?.path

    if (
      (!actorConversationMatchesProject || actorConversationId === undefined) &&
      !this.lookupLoaded
    ) {
      this.reconnectAfterLookup = true
      return
    }

    this.reconnectAfterLookup = false
    const conversationId =
      actorConversationMatchesProject && actorConversationId !== undefined
        ? actorConversationId
        : this.savedConversationId
    if (conversationId === uuidNIL) {
      return
    }

    this.actor.send({
      type: ZookeeperManagerTransitions.CacheSetupAndConnect,
      refParentSend: this.actor.send,
      conversationId,
    })
  }

  resumeInterruptedTurn() {
    if (!this.active) {
      return
    }
    const snapshot = this.actor.getSnapshot()
    if (
      !snapshot.matches(ZookeeperManagerStates.WaitForContinueCheck) ||
      !hasBeenInterruptedOnLast(snapshot.context.conversation?.exchanges ?? [])
    ) {
      return
    }
    this.userStoppedTurn = false
    this.resumeInterruptedTurnPending = true
    this.isResumingInterruptedTurnSignal.value = true
    this.continueCheck(snapshot, true)
  }

  clearConversation() {
    return this.switchConversation(undefined, true)
  }

  startConversation() {
    return this.switchConversation(undefined, false)
  }

  openConversation(conversationId: string) {
    if (!this.conversationIdsSignal.peek().includes(conversationId)) {
      return Promise.resolve()
    }
    return this.switchConversation(conversationId, false)
  }

  private async switchConversation(
    conversationId: string | undefined,
    clearHistory: boolean
  ) {
    if (!this.active || this.isClearingChatSignal.peek()) {
      return
    }

    this.isClearingChatSignal.value = true
    this.activeSubmission = undefined
    this.continueCheckGeneration += 1
    this.continueCheckInFlight = false
    this.autoResumeAfterDisconnect = false
    this.autoResumeAttemptedForTurn = false
    this.resumeInterruptedTurnPending = false
    this.isResumingInterruptedTurnSignal.value = false
    this.reconnectAfterLookup = false
    this.reconcileReconnect(this.actor.getSnapshot())
    const generation = ++this.clearOperationGeneration
    const isCurrentOperation = () =>
      this.active &&
      this.clearOperationGeneration === generation &&
      this.isClearingChatSignal.peek()
    const projectId = this.projectId

    try {
      if (clearHistory && projectId !== undefined && projectId !== uuidNIL) {
        await this.trackPersistence(
          this.deps.conversationStore.deleteProjectConversationId(projectId)
        )
      }
    } catch (error: unknown) {
      if (!isCurrentOperation()) {
        return
      }
      this.isClearingChatSignal.value = false
      const snapshot = this.actor.getSnapshot()
      this.reconcileReconnect(snapshot)
      this.flushQueue(snapshot)
      trap(error instanceof Error ? error : new Error(String(error)), {
        altErr: new Error('Could not clear chat. Please try again.'),
      })
      return
    }

    if (!isCurrentOperation()) {
      return
    }

    this.steeredId = null
    this.queueSignal.value = []
    this.lookupLoaded = true
    this.savedConversationId = conversationId
    this.lastSavedConversationId = conversationId
    this.currentConversationIdSignal.value = conversationId
    this.currentStatusSignal.value = 'idle'
    this.currentQuestionSignal.value = undefined
    if (clearHistory) {
      this.conversationIdsSignal.value = []
      this.conversationStatusesSignal.value = new Map()
      this.conversationQuestionsSignal.value = new Map()
      this.conversationSummariesSignal.value = new Map()
    }

    let startingFreshConversation = false
    const startFreshConversation = () => {
      if (startingFreshConversation) {
        return
      }
      this.clearSubscription?.unsubscribe()
      this.clearSubscription = undefined
      if (!isCurrentOperation()) {
        return
      }
      startingFreshConversation = true
      this.legacyHistory.finishPending()
      void this.legacyFileRequestProcessor.reset().then(() => {
        if (!isCurrentOperation()) {
          return
        }
        this.legacyHistory.reset()
        this.actor.send({
          type: ZookeeperManagerTransitions.CacheSetupAndConnect,
          refParentSend: this.actor.send,
          conversationId,
        })
        this.isClearingChatSignal.value = false
        this.reconcileReconnect(this.actor.getSnapshot())
      })
    }

    this.clearSubscription = this.actor.subscribe((snapshot) => {
      if (snapshot.matches(S.Await)) {
        startFreshConversation()
      }
    })
    this.actor.send({
      type: ZookeeperManagerTransitions.ConversationClose,
    })
    if (this.actor.getSnapshot().matches(S.Await)) {
      startFreshConversation()
    }
  }

  dispose() {
    if (!this.active) {
      return this.disposal ?? Promise.resolve()
    }

    this.active = false
    this.finishRebindWait?.()
    this.clearOperationGeneration += 1
    this.continueCheckGeneration += 1
    this.clearReconnectTimer()
    this.clearSubscription?.unsubscribe()
    this.actorSubscription?.unsubscribe()
    this.stopProjectEffect?.()
    this.stopFileWriteProgressEffect?.()
    toast.dismiss(this.fileWriteToastId)
    this.resumeInterruptedTurnPending = false
    this.isResumingInterruptedTurnSignal.value = false
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', this.handleOffline)
      window.removeEventListener('online', this.handleOnline)
    }

    if (this.wasPromptRunning) {
      this.wasPromptRunning = false
      setPromptRunning(this, this.deps.billing, this.apiToken, false)
    }
    this.legacyHistory.finishPending()
    const workerDisposal = this.legacyFileRequestProcessor
      .dispose()
      .finally(() => this.legacyHistory.dispose())
    this.disposal = Promise.allSettled([
      workerDisposal,
      this.cloudRefreshQueue,
      ...this.persistenceOperations,
    ]).then((results) => {
      const failure = results.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') {
        return Promise.reject(failure.reason)
      }
    })
    stopZookeeperManagerActor(this.actor)
    return this.disposal
  }

  private getZdsProject(): ZDSProject | undefined {
    const project = this.deps.project.value
    return project?.projectIORefSignal.value.path === this.projectPath
      ? project
      : undefined
  }

  private getReadyZdsProject(): ZDSProject | undefined {
    const project = this.getZdsProject()
    return project?.executingEditor.value === this.deps.kclManager &&
      project.executingFileEntry.value.path === this.deps.kclManager.path
      ? project
      : undefined
  }

  private getProject(): Project | undefined {
    return (
      this.getZdsProject()?.projectIORefSignal.value ?? this.projectReference
    )
  }

  private async process(
    prompt: string,
    mode: MlCopilotModeId | undefined,
    attachments: File[],
    isCurrent = () => true
  ): Promise<boolean> {
    const zdsProject = this.getReadyZdsProject()
    if (!zdsProject) {
      return false
    }
    const project = zdsProject.projectIORefSignal.value
    const loaderFile = zdsProject.executingFileEntry.value

    const kclManager = this.deps.kclManager
    const editorCode = kclManager.code
    const editorPath = kclManager.path
    const selections = kclManager.modelingState?.context.selectionRanges ?? null
    let projectFiles: Awaited<ReturnType<typeof collectProjectFiles>>
    let wasmInstance: Awaited<KclManager['wasmInstancePromise']>
    try {
      const promptInputs = await Promise.all([
        collectProjectFiles({
          fileOperations: this.deps.fileOperations,
          selectedFileContents: editorCode,
          selectedFilePath: editorPath,
          fileNames: kclManager.execState.filenames,
          projectContext: project,
        }),
        kclManager.wasmInstancePromise,
      ])
      projectFiles = promptInputs[0]
      wasmInstance = promptInputs[1]
    } catch (error: unknown) {
      if (
        !this.active ||
        !isCurrent() ||
        !this.isProjectEpochCurrent(
          zdsProject,
          loaderFile.path,
          editorPath,
          editorCode
        )
      ) {
        return false
      }
      return Promise.reject(error)
    }
    const snapshot = this.actor.getSnapshot()
    if (
      !this.active ||
      !isCurrent() ||
      !this.isProjectEpochCurrent(
        zdsProject,
        loaderFile.path,
        editorPath,
        editorCode
      ) ||
      !this.isReadyForPrompt(snapshot)
    ) {
      return false
    }

    this.userStoppedTurn = false
    this.autoResumeAttemptedForTurn = false
    this.actor.send({
      type: ZookeeperManagerTransitions.MessageSend,
      prompt,
      projectForPromptOutput: project,
      applicationProjectDirectory: getParentAbsolutePath(project.path),
      fileSelectedDuringPrompting: {
        entry: loaderFile,
        content: editorCode,
      },
      projectFiles,
      selections,
      artifactGraph: kclManager.artifactGraph,
      kclManager,
      engineCommandManager: kclManager.engineCommandManager,
      wasmInstance,
      mode,
      additionalFiles: attachments,
    })
    return true
  }

  private handleSnapshot(snapshot: ZookeeperSnapshot) {
    if (!this.active) {
      return
    }

    if (!this.isClearingChatSignal.peek()) {
      this.currentConversationIdSignal.value = snapshot.context.conversationId
      const conversation = snapshot.context.conversation
      const status = conversation ? getConversationStatus(conversation) : 'idle'
      const question = conversation
        ? getLatestConversationQuestion(conversation)
        : undefined
      this.currentStatusSignal.value = status
      this.currentQuestionSignal.value = question
      const id = snapshot.context.conversationId
      if (id && conversation) {
        if (this.conversationStatusesSignal.peek().get(id) !== status) {
          const statuses = new Map(this.conversationStatusesSignal.peek())
          statuses.set(id, status)
          this.conversationStatusesSignal.value = statuses
        }
        if (this.conversationQuestionsSignal.peek().get(id) !== question) {
          const questions = new Map(this.conversationQuestionsSignal.peek())
          if (question) questions.set(id, question)
          else questions.delete(id)
          this.conversationQuestionsSignal.value = questions
        }
        const summary = getConversationPromptSummary(conversation)
        if (
          summary &&
          this.conversationSummariesSignal.peek().get(id) !== summary
        ) {
          const summaries = new Map(this.conversationSummariesSignal.peek())
          summaries.set(id, summary)
          this.conversationSummariesSignal.value = summaries
        }
      }
    }

    if (snapshot.context.setupFailed) {
      this.autoResumeAfterDisconnect = false
    } else if (
      snapshot.context.abruptlyClosed &&
      this.wasPromptRunning &&
      !this.userStoppedTurn &&
      !this.autoResumeAttemptedForTurn &&
      hasBeenInterruptedOnLast(snapshot.context.conversation?.exchanges ?? [])
    ) {
      this.autoResumeAfterDisconnect = true
    }

    this.refreshCloudProjectFromSnapshot(snapshot)

    this.handleLegacyContentUpdates(snapshot)
    this.updateBilling(snapshot.context.awaitingResponse)
    this.saveConversationId(snapshot)
    this.saveConversationSummary(snapshot)
    this.continueCheck(snapshot)
    this.tryConnectWhenIdle(snapshot)
    this.reconcileReconnect(snapshot)
    this.flushQueue(snapshot)
  }

  /** Remove this path with registry/legacy after the Zookeeper tool rollout. */
  private handleLegacyContentUpdates(snapshot: ZookeeperSnapshot) {
    try {
      this.legacyHistory.handleActorSnapshot(snapshot)
    } catch (error: unknown) {
      console.error('Failed to update Zookeeper history.', error)
    }
    try {
      this.legacyFileRequestProcessor.handleActorSnapshot(snapshot)
    } catch (error: unknown) {
      console.error('Failed to process Zookeeper file updates.', error)
    }
  }

  private refreshCloudProjectFromSnapshot(snapshot: ZookeeperSnapshot) {
    const projectId = this.getProject()?.cloudProjectId
    const project = this.getProject()
    if (!projectId || !project) return
    const storage = this.deps.session.storageFor(project.path)
    const change = snapshot.context.cloudProjectChange
    let refresh = false
    if (change && change !== this.lastCloudChange) {
      this.lastCloudChange = change
      if (
        change.projectId === projectId &&
        !this.cloudToolCalls.has(change.callId)
      ) {
        this.cloudToolCalls.add(change.callId)
        refresh = true
      }
    }
    if (!refresh) return
    const cloudChangeGeneration = ++this.cloudChangeGeneration
    const generation = this.clearOperationGeneration
    const isCurrent = () =>
      this.active &&
      this.cloudChangeGeneration === cloudChangeGeneration &&
      this.clearOperationGeneration === generation &&
      this.getProject()?.cloudProjectId === projectId
    this.pendingCloudRefreshes += 1
    let filesRefreshed = false
    this.cloudRefreshQueue = this.cloudRefreshQueue
      .catch(reportRejection)
      .then(async () => {
        if (!isCurrent()) return
        await storage.refresh(isCurrent, change?.revision)
        filesRefreshed = true
        if (!isCurrent()) return
        const project = this.getReadyZdsProject()
        if (!project) return
        await project.reloadFilesFromStorage(isCurrent)
        if (!isCurrent()) return
        if (
          !(await this.deps.fileOperations.exists(this.deps.kclManager.path))
        ) {
          const currentProject = this.getProject()
          if (!isCurrent() || !currentProject) return
          if (
            !(await this.deps.fileOperations.exists(
              currentProject.default_file
            ))
          )
            return
          if (!isCurrent()) return
          await this.deps.session.openFile(currentProject.default_file, {
            projectPath: currentProject.path,
          })
        }
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return
        reportRejection(error)
        toast.error(
          filesRefreshed
            ? 'Cloud files refreshed, but modeling could not be updated.'
            : 'Could not refresh the cloud project. Your current files were kept. Resolve any failed saves before reloading.'
        )
      })
      .finally(() => {
        this.pendingCloudRefreshes -= 1
        if (!this.active || this.pendingCloudRefreshes) return
        const current = this.actor.getSnapshot()
        this.continueCheck(current, this.resumeInterruptedTurnPending)
        this.flushQueue(current)
      })
  }

  private updateBilling(isPromptRunning: boolean) {
    if (isPromptRunning === this.wasPromptRunning) {
      return
    }

    this.wasPromptRunning = isPromptRunning
    setPromptRunning(this, this.deps.billing, this.apiToken, isPromptRunning)
  }

  private saveConversationId(snapshot: ZookeeperSnapshot) {
    const projectId = this.projectId
    const conversationId = snapshot.context.conversationId
    if (
      this.isClearingChatSignal.peek() ||
      projectId === undefined ||
      projectId === uuidNIL ||
      conversationId === undefined ||
      conversationId === this.lastSavedConversationId ||
      this.savingConversationIds.has(conversationId)
    ) {
      return
    }

    this.savingConversationIds.add(conversationId)
    const operation = this.deps.conversationStore
      .saveProjectConversationId({ projectId, conversationId })
      .then(() => {
        this.lastSavedConversationId = conversationId
        if (!this.conversationIdsSignal.peek().includes(conversationId)) {
          this.conversationIdsSignal.value = [
            ...this.conversationIdsSignal.peek(),
            conversationId,
          ]
        }
      }, reportRejection)
      .finally(() => this.savingConversationIds.delete(conversationId))
    void this.trackPersistence(operation)
  }

  private saveConversationSummary(snapshot: ZookeeperSnapshot) {
    const projectId = this.projectId
    const conversationId = snapshot.context.conversationId
    const conversation = snapshot.context.conversation
    if (
      this.isClearingChatSignal.peek() ||
      !projectId ||
      projectId === uuidNIL ||
      !conversationId ||
      !conversation
    )
      return
    const summary = getConversationPromptSummary(conversation)?.slice(0, 140)
    if (
      !summary ||
      (this.conversationSummariesSignal.peek().get(conversationId) ===
        summary &&
        this.savingSummaries.get(conversationId) === summary)
    )
      return
    if (this.savingSummaries.get(conversationId) === summary) return
    this.savingSummaries.set(conversationId, summary)
    const operation = this.deps.conversationStore
      .saveProjectConversationSummary({ projectId, conversationId, summary })
      .catch((error: unknown) => {
        this.savingSummaries.delete(conversationId)
        reportRejection(error)
      })
    void this.trackPersistence(operation)
  }

  private trackPersistence<T>(operation: Promise<T>): Promise<T> {
    const completion = operation.then(
      () => undefined,
      () => undefined
    )
    this.persistenceOperations.add(completion)
    void completion.then(() => this.persistenceOperations.delete(completion))
    return operation
  }

  private loadConversationId() {
    const projectId = this.projectId
    this.lookupLoaded = false
    this.savedConversationId = undefined
    this.lastSavedConversationId =
      this.actor.getSnapshot().context.conversationId

    const finish = (conversationId: string | undefined) => {
      if (!this.active || this.lookupLoaded) {
        return
      }
      this.lookupLoaded = true
      this.savedConversationId = conversationId
      if (this.reconnectAfterLookup) {
        this.reconnect()
        return
      }
      this.tryConnectWhenIdle(this.actor.getSnapshot())
    }

    if (projectId === undefined || projectId === uuidNIL) {
      finish(undefined)
      return
    }

    const list = this.deps.conversationStore
      .getProjectConversationIds(projectId)
      .then((conversationIds) => {
        if (this.active) {
          this.conversationIdsSignal.value = conversationIds
        }
      })
      .catch(reportRejection)
    void this.trackPersistence(list)

    const summaries = this.deps.conversationStore
      .getProjectConversationSummaries(projectId)
      .then((saved) => {
        if (this.active) {
          this.conversationSummariesSignal.value = new Map([
            ...saved,
            ...this.conversationSummariesSignal.peek(),
          ])
          for (const [id, summary] of saved) {
            this.savingSummaries.set(id, summary)
          }
        }
      })
      .catch(reportRejection)
    void this.trackPersistence(summaries)

    const lookup = this.deps.conversationStore
      .getProjectConversationId(projectId)
      .then(finish)
      .catch((error: unknown) => {
        if (!this.active || this.lookupLoaded) {
          return
        }
        reportRejection(error)
        finish(undefined)
      })
    void this.trackPersistence(lookup)
  }

  private tryConnectWhenIdle(snapshot: ZookeeperSnapshot) {
    if (
      !this.active ||
      this.isClearingChatSignal.peek() ||
      this.showManualConnectSignal.peek() ||
      !this.lookupLoaded ||
      this.projectId === uuidNIL ||
      this.savedConversationId === uuidNIL ||
      snapshot.context.cachedSetup !== undefined
    ) {
      return
    }

    const isIdle =
      snapshot.matches({
        [ZookeeperManagerStates.Ready]: {
          [ZookeeperManagerStates.Request]: S.Await,
        },
      }) || snapshot.value === S.Await
    if (
      !isIdle ||
      snapshot.context.conversation !== undefined ||
      snapshot.context.abruptlyClosed ||
      this.getProject() === undefined
    ) {
      return
    }

    this.actor.send({
      type: ZookeeperManagerTransitions.CacheSetupAndConnect,
      refParentSend: this.actor.send,
      conversationId: this.savedConversationId,
    })
  }

  private continueCheck(
    snapshot: ZookeeperSnapshot,
    resumeInterruptedTurn = false
  ) {
    if (!this.active || this.isClearingChatSignal.peek()) {
      return
    }
    if (!snapshot.matches(ZookeeperManagerStates.WaitForContinueCheck)) {
      if (this.continueCheckInFlight) {
        this.continueCheckGeneration += 1
      }
      this.continueCheckInFlight = false
      this.resumeInterruptedTurnPending = false
      this.isResumingInterruptedTurnSignal.value = false
      return
    }
    const interrupted = hasBeenInterruptedOnLast(
      snapshot.context.conversation?.exchanges ?? []
    )
    if (
      interrupted &&
      this.autoResumeAfterDisconnect &&
      !this.userStoppedTurn
    ) {
      this.autoResumeAfterDisconnect = false
      this.autoResumeAttemptedForTurn = true
      this.resumeInterruptedTurnPending = true
      this.isResumingInterruptedTurnSignal.value = true
    }
    if (
      this.continueCheckInFlight ||
      this.legacyFileRequestProcessor.hasPendingRequests ||
      this.pendingCloudRefreshes > 0
    ) {
      return
    }

    if (!interrupted) {
      this.autoResumeAfterDisconnect = false
      const project = this.getProject()
      if (!project) {
        return
      }
      this.actor.send({
        type: ZookeeperManagerStates.ContinueCheck,
        projectName: project.name,
        projectId: project.cloudProjectId
          ? `cloud:${project.cloudProjectId}`
          : `local:${project.projectId ?? project.path}`,
        projectFiles: [],
      })
      return
    }
    if (!resumeInterruptedTurn && !this.resumeInterruptedTurnPending) {
      return
    }

    const zdsProject = this.getReadyZdsProject()
    if (!zdsProject) {
      return
    }
    const project = zdsProject.projectIORefSignal.value
    this.continueCheckInFlight = true
    const generation = ++this.continueCheckGeneration
    const loaderFile = zdsProject.executingFileEntry.value
    const kclManager = this.deps.kclManager
    const editorCode = kclManager.code
    const editorPath = kclManager.path
    this.isResumingInterruptedTurnSignal.value = true
    void collectProjectFiles({
      fileOperations: this.deps.fileOperations,
      selectedFileContents: editorCode,
      selectedFilePath: editorPath,
      fileNames: kclManager.execState.filenames,
      projectContext: project,
    })
      .then((projectFiles) => {
        if (
          !this.active ||
          this.continueCheckGeneration !== generation ||
          !this.isProjectEpochCurrent(
            zdsProject,
            loaderFile.path,
            editorPath,
            editorCode
          ) ||
          !this.actor
            .getSnapshot()
            .matches(ZookeeperManagerStates.WaitForContinueCheck)
        ) {
          return
        }
        this.resumeInterruptedTurnPending = false
        this.actor.send({
          type: ZookeeperManagerStates.ContinueCheck,
          projectName: project.name,
          projectId: project.cloudProjectId
            ? `cloud:${project.cloudProjectId}`
            : `local:${project.projectId ?? project.path}`,
          projectFiles,
          engineApiCallId: kclManager.engineCommandManager.apiCallId,
          activeFile: activeFileRelativeToProject({
            currentFileEntry: loaderFile,
            applicationProjectDirectory: getParentAbsolutePath(project.path),
          }),
        })
      })
      .catch((error: unknown) => {
        if (!this.active || this.continueCheckGeneration !== generation) {
          return
        }
        if (
          !this.isProjectEpochCurrent(
            zdsProject,
            loaderFile.path,
            editorPath,
            editorCode
          )
        ) {
          return
        }
        this.resumeInterruptedTurnPending = false
        this.continueCheckInFlight = false
        reportRejection(error)
      })
      .finally(() => {
        if (this.continueCheckGeneration === generation) {
          this.continueCheckInFlight = false
          this.isResumingInterruptedTurnSignal.value = false
          if (
            this.resumeInterruptedTurnPending &&
            this.getReadyZdsProject() !== undefined
          ) {
            queueMicrotask(() => {
              this.continueCheck(this.actor.getSnapshot(), true)
            })
          }
        }
      })
  }

  private isReadyForPrompt(snapshot: ZookeeperSnapshot) {
    return (
      !this.legacyFileRequestProcessor.hasPendingRequests &&
      this.pendingCloudRefreshes === 0 &&
      snapshot.matches({
        [ZookeeperManagerStates.Ready]: {
          [ZookeeperManagerStates.Request]: S.Await,
        },
      }) &&
      !snapshot.context.awaitingResponse
    )
  }

  private isProjectEpochCurrent(
    project: ZDSProject,
    filePath: string,
    editorPath: string,
    editorCode: string
  ) {
    return (
      this.getReadyZdsProject() === project &&
      this.deps.kclManager.path === editorPath &&
      this.deps.kclManager.code === editorCode &&
      project.executingFileEntry.value.path === filePath
    )
  }

  private flushQueue(snapshot: ZookeeperSnapshot) {
    if (
      !this.active ||
      !this.isReadyForPrompt(snapshot) ||
      this.isClearingChatSignal.peek() ||
      this.activeSubmission !== undefined ||
      this.getReadyZdsProject() === undefined ||
      this.queueSignal.peek().length === 0
    ) {
      return
    }

    const queue = this.queueSignal.peek()
    const steeredIndex =
      this.steeredId === null
        ? -1
        : queue.findIndex((message) => message.id === this.steeredId)
    const nextIndex = steeredIndex === -1 ? 0 : steeredIndex
    const next = queue[nextIndex]
    const submission = {
      messageId: next.id,
    }
    this.activeSubmission = submission
    let processingFailed = false

    void this.process(
      next.text,
      next.mode,
      next.attachments,
      () =>
        this.activeSubmission === submission &&
        !this.isClearingChatSignal.peek() &&
        this.queueSignal.peek().some((message) => message.id === next.id)
    )
      .then((result) => {
        if (!result) {
          return
        }
        if (this.steeredId === next.id) {
          this.steeredId = null
        }
        this.queueSignal.value = this.queueSignal
          .peek()
          .filter((message) => message.id !== next.id)
      })
      .catch((error: unknown) => {
        processingFailed = true
        reportRejection(error)
      })
      .finally(() => {
        if (this.activeSubmission !== submission) {
          return
        }
        this.activeSubmission = undefined
        if (!processingFailed) {
          this.flushQueue(this.actor.getSnapshot())
        }
      })
  }

  private handleOffline = () => {
    if (!this.active) {
      return
    }
    this.reconnectAfterLookup = false
    this.showManualConnectSignal.value = true
    this.actor.send({ type: ZookeeperManagerTransitions.NetworkOffline })
  }

  private handleOnline = () => {
    if (!this.active) {
      return
    }
    this.showManualConnectSignal.value = false
    this.reconnect()
  }

  private reconcileReconnect(snapshot: ZookeeperSnapshot) {
    const shouldReconnect =
      snapshot.context.abruptlyClosed &&
      !snapshot.context.setupFailed &&
      !this.showManualConnectSignal.peek() &&
      !this.isClearingChatSignal.peek()

    if (!shouldReconnect) {
      this.clearReconnectTimer()
      return
    }
    if (this.reconnectTimer !== undefined) {
      return
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.reconnect()
    }, 3000)
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer === undefined) {
      return
    }
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }
}

export function createZookeeperSessionController(
  dependencies: ZookeeperSessionControllerDependencies
): ZookeeperSessionController {
  return new SessionController(dependencies)
}
