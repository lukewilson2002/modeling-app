import { PROJECT_SETTINGS_FILE_NAME } from '@src/lib/constants'
import { readTextFile } from '@src/lib/fileSystem/readTextFile'
import fsZds from '@src/lib/fs-zds'
import {
  getZookeeperConversationMetadataFromProjectTomlContents,
  getZookeeperConversationSummariesFromProjectTomlContents,
} from '@src/lib/projectTomlMetadata'
import { isErr } from '@src/lib/trap'
import type { FileOperationsRegistryService } from '@src/registry/contracts/fileOperations'

export interface ProjectConversationOverview {
  conversationIds: readonly string[]
  summaries: ReadonlyMap<string, string>
}

export async function readProjectConversationOverview(
  fileOperations: Pick<FileOperationsRegistryService, 'readFile'>,
  projectPath: string,
  environmentName: string
): Promise<ProjectConversationOverview> {
  const contents = await readTextFile(
    fileOperations,
    fsZds.join(projectPath, PROJECT_SETTINGS_FILE_NAME)
  )
  const metadata = getZookeeperConversationMetadataFromProjectTomlContents(
    contents,
    environmentName
  )
  if (isErr(metadata)) return Promise.reject(metadata)
  const summaries = getZookeeperConversationSummariesFromProjectTomlContents(
    contents,
    environmentName
  )
  if (isErr(summaries)) return Promise.reject(summaries)
  return { conversationIds: metadata.conversationIds, summaries }
}
