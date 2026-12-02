import { zookeeperRuntimeRegistryItem } from '@src/lib/zookeeper/registry/runtime'

import {
  nullableStatusBarItem,
  statusBarLocalItemsFacet,
} from '@src/registry/contracts/statusBar'
import { createZdsPlugin } from '@src/registry/createZdsPlugin'
import { factory as defineFactory, contribute, type Factory } from 'plankton'
import { createElement, lazy, Suspense } from 'react'

const ZookeeperCreditsMenu = lazy(async () => {
  const { ZookeeperCreditsMenu } = await import(
    '@src/components/ZookeeperCreditsMenu'
  )
  return { default: ZookeeperCreditsMenu }
})

const ZookeeperCreditsStatusBarItem = () =>
  createElement(
    Suspense,
    { fallback: null },
    createElement(ZookeeperCreditsMenu)
  )
const zookeeperCreditsStatusBarItem = defineFactory({
  key: 'zookeeper.credits-status-bar-item',
  create: () => {
    return {
      items: [
        contribute(statusBarLocalItemsFacet, () =>
          nullableStatusBarItem({
            id: 'zookeeper-credits',
            scopes: ['file'],
            component: ZookeeperCreditsStatusBarItem,
          })
        ),
      ],
    }
  },
}) satisfies Factory
const zookeeper = createZdsPlugin({
  id: 'zookeeper',
  title: 'Zookeeper',
  description: 'AI-assisted modeling conversation and project editing tools.',
  items: [zookeeperRuntimeRegistryItem, zookeeperCreditsStatusBarItem],
  defaultSetting: 'core',
})

export default zookeeper
