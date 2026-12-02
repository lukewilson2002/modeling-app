import { Facet } from 'plankton'
import type { ComponentType } from 'react'

/** UI that remains mounted while the selected route or project changes. */
export interface AppShellRail {
  id: string
  side: 'start' | 'end'
  Component: ComponentType
  WorkspaceComponent?: ComponentType
  open?: () => void
  close?: () => void
}

export const appShellRailsFacet = new Facet<
  AppShellRail,
  readonly AppShellRail[]
>('app-shell-rails', (rails) => rails)
