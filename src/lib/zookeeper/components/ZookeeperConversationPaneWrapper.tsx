import { Menu } from '@headlessui/react'
import { LayoutPanel, LayoutPanelHeader } from '@src/components/layout/Panel'
import { HeaderMenu } from '@src/components/layout/Panel/HeaderMenu'
import { useModelingContext } from '@src/hooks/useModelingContext'
import { useApp } from '@src/lib/boot'
import { browserSaveFile } from '@src/lib/browserSaveFile'
import type { AreaTypeComponentProps } from '@src/lib/layout'
import { ZookeeperConversationPane } from '@src/lib/zookeeper/components/ZookeeperConversationPane'
import type { ZookeeperSessionController } from '@src/lib/zookeeper/registry/controller'
import type { ModelingMachineContext } from '@src/machines/modelingSharedTypes'
import {
  ZookeeperConversationToMarkdown,
  type ZookeeperManagerActor,
} from '@src/lib/zookeeper/zookeeperManagerMachine'

export function ZookeeperConversationPaneWrapper(
  props: Pick<AreaTypeComponentProps, 'layout' | 'onClose'> & {
    controller: ZookeeperSessionController
  }
) {
  const { context: contextModeling } = useModelingContext()

  return (
    <ZookeeperConversationPanel
      controller={props.controller}
      id={props.layout.id}
      title={props.layout.label}
      onClose={props.onClose}
      selectionRanges={contextModeling.selectionRanges}
    />
  )
}

export function ZookeeperConversationPanel({
  controller,
  id,
  title,
  onClose,
  selectionRanges,
}: {
  controller: ZookeeperSessionController
  id: string
  title: string
  onClose?: () => void
  selectionRanges: ModelingMachineContext['selectionRanges'] | null
}) {
  const { auth, settings } = useApp()
  const settingsValues = settings.useSettings()
  const user = auth.useUser()

  return (
    <LayoutPanel title={title} id={`${id}-pane`} className="border-none">
      <LayoutPanelHeader
        id={id}
        icon="sparkles"
        title="Zookeeper"
        onClose={onClose}
        Menu={<ZookeeperConversationMenu actor={controller.actor} />}
      />
      <ZookeeperConversationPane
        controller={controller}
        selectionRanges={selectionRanges}
        zookeeperMode={settingsValues.app.zookeeperMode}
        userAvatarSrc={user?.image}
        onMlCopilotModeChange={(mode) => {
          settings.actor.send({
            type: 'set.app.zookeeperMode',
            data: { level: 'project', value: mode },
          })
        }}
      />
    </LayoutPanel>
  )
}

const ZookeeperConversationMenu = ({
  actor,
}: {
  actor: ZookeeperManagerActor
}) => (
  <HeaderMenu>
    <Menu.Item>
      <button
        type="button"
        onClick={() => {
          const context = actor.getSnapshot().context
          const markdown = ZookeeperConversationToMarkdown(context.conversation)
          const blob = new Blob([new TextEncoder().encode(markdown)], {
            type: 'text/markdown',
          })
          void browserSaveFile(
            blob,
            `${context.conversationId ?? new Date().toISOString()}.md`,
            ''
          )
        }}
        className="menuButton"
      >
        <span>Export conversation</span>
      </button>
    </Menu.Item>
  </HeaderMenu>
)
