import { expect, test } from '@e2e/playwright/zoo-test'
import type { MlCopilotServerMessage } from '@kittycad/lib'
import { decode } from '@msgpack/msgpack'
import { DefaultLayoutPaneID } from '@src/lib/layout/configs/default'
import { createTwoFilesPatch } from 'diff'

// See zookeeper/text_to_cad/zookeeper_magic_bypass.py
const ZK_MOCK_REPLY_MARKER =
  'ZOO_MAGIC_STRING_TRIGGER_MOCK_REPLY_D39D279C6F84FA63AD49364FDEFB4A27D0E15BA7FB0975D4D6E003A8A594E460'
const ZOOKEEPER_TEST_TAGS = ['@desktop', '@web', '@zookeeper']

test.describe(
  'Zookeeper tests',
  { tag: [...ZOOKEEPER_TEST_TAGS, '@localRenderer'] },
  () => {
    test(
      'App controls stay together at the top left on Home and in a project',
      { tag: ['@web', '@browsers'] },
      async ({ page, homePage, scene }) => {
        await page.setBodyDimensions({ width: 1500, height: 1000 })
        for (const inProject of [false, true]) {
          if (inProject) {
            await homePage.goToModelingScene()
            await scene.settled()
          }
          const header = page.getByTestId('app-header')
          const logo = header.getByTestId('app-logo')
          const avatar = header.getByTestId('user-sidebar-toggle')
          const settings = header.getByTestId('settings-link')
          await expect(settings).toBeVisible()
          const logoBox = await logo.boundingBox()
          const avatarBox = await avatar.boundingBox()
          const settingsBox = await settings.boundingBox()
          if (!logoBox || !avatarBox || !settingsBox)
            throw new Error('Missing app controls')
          expect(avatarBox.x).toBeGreaterThanOrEqual(logoBox.x + logoBox.width)
          expect(settingsBox.x).toBeGreaterThanOrEqual(
            avatarBox.x + avatarBox.width
          )
          expect(settingsBox.x + settingsBox.width).toBeLessThan(400)
          await expect(
            page.locator('#statusbar').getByTestId('settings-link')
          ).toHaveCount(0)
          await avatar.click()
          const menuBox = await page.getByTestId('user-dropdown').boundingBox()
          expect(menuBox?.x).toBeGreaterThanOrEqual(0)
          await page.keyboard.press('Escape')
          await settings.click()
          await expect(page).toHaveURL(
            inProject ? /\/file\/.*\/settings\?tab=project/ : /\/home\/settings/
          )
          await page.getByTestId('settings-close-button').click()
        }
      }
    )

    test(
      'Hovering projects floats the list while the conversation resizes the scene',
      { tag: ['@web', '@browsers'] },
      async ({ page, homePage, scene, toolbar, copilot }) => {
        await page.setBodyDimensions({ width: 1500, height: 1000 })
        await homePage.goToModelingScene()
        await scene.settled()
        await toolbar.closePane(DefaultLayoutPaneID.Code)
        const rail = page.getByRole('complementary', {
          name: 'Zookeeper conversations',
        })
        const logo = rail.getByRole('img', { name: 'mlEphant' })
        await expect(logo).toBeVisible()
        await expect
          .poll(() =>
            logo.evaluate(
              (element) =>
                element instanceof HTMLVideoElement &&
                !element.paused &&
                element.currentTime > 0
            )
          )
          .toBe(true)
        const sceneElement = page.getByTestId('stream')
        await sceneElement.hover({ position: { x: 600, y: 300 } })
        const compactBounds = await rail.boundingBox()
        const fullScene = await sceneElement.boundingBox()
        if (!compactBounds || !fullScene)
          throw new Error('Missing project rail or scene')

        await rail.hover()
        await expect
          .poll(async () => (await rail.boundingBox())?.width ?? 0)
          .toBeGreaterThan(compactBounds.width)
        await expect
          .poll(async () => (await sceneElement.boundingBox())?.width)
          .toBe(fullScene.width)

        await toolbar.openPane(DefaultLayoutPaneID.Zookeeper)
        await expect(copilot.conversationInput).toBeVisible()
        const workspace = page.getByRole('main', {
          name: 'Conversation workspace',
        })
        await workspace.hover({ position: { x: 400, y: 100 } })
        await expect
          .poll(async () => (await rail.boundingBox())?.width)
          .toBe(compactBounds.width)
        await expect
          .poll(
            async () =>
              (await sceneElement.boundingBox())?.width ?? fullScene.width
          )
          .toBeLessThan(fullScene.width)
        const chatBounds = await workspace.boundingBox()
        const reducedScene = await sceneElement.boundingBox()
        if (!chatBounds || !reducedScene)
          throw new Error('Missing conversation or scene')
        expect(fullScene.width - reducedScene.width).toBeCloseTo(
          chatBounds.width,
          0
        )

        await rail.hover()
        await expect(
          rail.getByRole('heading', { name: 'Zookeeper' })
        ).toBeVisible()
        await expect
          .poll(async () => (await sceneElement.boundingBox())?.width)
          .toBe(reducedScene.width)
        await expect
          .poll(async () => (await workspace.boundingBox())?.x)
          .toBe(chatBounds.x)
        await toolbar.closePane(DefaultLayoutPaneID.Zookeeper)
        await expect
          .poll(async () => (await sceneElement.boundingBox())?.width)
          .toBe(fullScene.width)
      }
    )

    test('Happy path: new project, easy prompt, good result', async ({
      page,
      editor,
      homePage,
      scene,
      toolbar,
      copilot,
    }) => {
      let holdResponses = false
      let originalCode = ''
      let zookeeperConnectionCount = 0
      let releaseResponses: () => void = () => {
        throw new Error('Zookeeper WebSocket was not intercepted')
      }
      await page.routeWebSocket('**/ws/ml/copilot**', (client) => {
        zookeeperConnectionCount += 1
        const bufferedMessages: Parameters<typeof client.send>[0][] = []
        const server = client.connectToServer()
        server.onMessage((message) => {
          const response = (
            typeof message === 'string' ? JSON.parse(message) : decode(message)
          ) as MlCopilotServerMessage
          const result =
            'tool_output' in response && response.tool_output.result
          if (
            result &&
            result.type === 'edit_kcl_code' &&
            !result.zookeeper_edit_patch
          ) {
            // The backend's magic reply predates patch-listed writes. Give this
            // test response a real modification patch for the existing main.kcl.
            const code = result.outputs?.['main.kcl']
            if (typeof code !== 'string') {
              throw new Error('Canned Zookeeper reply must include main.kcl')
            }
            result.zookeeper_edit_patch = {
              run_id: '00000000-0000-4000-8000-000000000001',
              changed_files: [
                {
                  path: 'main.kcl',
                  status: 'modified',
                  diff: createTwoFilesPatch(
                    'a/main.kcl',
                    'b/main.kcl',
                    originalCode,
                    code
                  ),
                },
              ],
            }
            message = JSON.stringify(response)
          }
          if (holdResponses) {
            bufferedMessages.push(message)
            return
          }
          client.send(message)
        })
        releaseResponses = () => {
          for (const message of bufferedMessages.splice(0)) {
            client.send(message)
          }
        }
      })
      await page.reload()
      await page.setBodyDimensions({ width: 1500, height: 1000 })
      await homePage.goToModelingScene()
      await scene.settled()

      await test.step('Submit basic prompt', async () => {
        const prompt = `make a 10x10x10cm cube centered on the origin, name the last variable "cube" [${ZK_MOCK_REPLY_MARKER}]`

        originalCode = await editor.getCurrentCode()
        await toolbar.closePane(DefaultLayoutPaneID.Code)
        await toolbar.openPane(DefaultLayoutPaneID.Zookeeper)
        await copilot.setMode('fast')
        await copilot.conversationInput.fill(prompt)
        await expect(copilot.submitButton).toBeEnabled()
        expect(zookeeperConnectionCount).toBe(1)
        holdResponses = true
        await copilot.submitButton.click()
        await expect(page.getByTestId('ml-request-chat-bubble')).toContainText(
          prompt
        )
        await expect(copilot.placeHolderResponse).toBeVisible()

        const zookeeperPaneButton = page
          .getByTestId('zookeeper-conversation-row')
          .filter({ hasText: 'make a 10x10x10cm cube' })
        await toolbar.closePane(DefaultLayoutPaneID.Zookeeper)
        await expect(zookeeperPaneButton).toHaveAttribute(
          'aria-label',
          /working/
        )
        expect(zookeeperConnectionCount).toBe(1)
        holdResponses = false
        releaseResponses()
        await expect(zookeeperPaneButton).toHaveAttribute(
          'aria-label',
          /complete/,
          { timeout: 30_000 }
        )
        expect(zookeeperConnectionCount).toBe(1)

        await toolbar.openPane(DefaultLayoutPaneID.Code)
        await expect(editor.codeContent).toContainText('sketch', {
          timeout: 30_000,
        })
        await scene.settled()
        expect(zookeeperConnectionCount).toBe(1)

        await toolbar.openPane(DefaultLayoutPaneID.Zookeeper)
        await expect(copilot.conversationInput).toBeVisible()
        await expect(copilot.placeHolderResponse).not.toBeVisible({
          timeout: 30_000,
        })
        expect(zookeeperConnectionCount).toBe(1)
        await expect(page.getByTestId('ml-response-chat-bubble')).toBeVisible()
        await toolbar.closePane(DefaultLayoutPaneID.Zookeeper)

        await toolbar.closePane(DefaultLayoutPaneID.Code)
        await toolbar.openPane(DefaultLayoutPaneID.FeatureTree)
        await scene.settled()
        const extrude = await toolbar.getFeatureTreeOperation('cube', 0)
        await expect(extrude).toBeVisible()
      })
    })
    test(
      'A new chat keeps the previous conversation in the rail',
      { tag: ['@desktop', '@web'] },
      async ({ page, homePage, scene, toolbar, copilot }) => {
        let holdResponses = false
        let zookeeperConnectionCount = 0
        await page.routeWebSocket('**/ws/ml/copilot**', (client) => {
          zookeeperConnectionCount += 1
          const server = client.connectToServer()
          server.onMessage((message) => {
            if (!holdResponses) {
              client.send(message)
            }
          })
        })
        await page.reload()
        await page.setBodyDimensions({ width: 1500, height: 1000 })
        await homePage.goToModelingScene()
        await scene.settled()

        await test.step('Submit placeholder prompt', async () => {
          await toolbar.closePane(DefaultLayoutPaneID.Code)
          await toolbar.openPane(DefaultLayoutPaneID.Zookeeper)
          await copilot.conversationInput.fill(
            `This is a test prompt [${ZK_MOCK_REPLY_MARKER}]`
          )
          await expect(copilot.submitButton).toBeEnabled()
          holdResponses = true
          await copilot.submitButton.click()
          await expect(copilot.placeHolderResponse).toBeVisible()
        })

        await test.step('Keep the current chat when clearing is dismissed', async () => {
          const originalConnectionCount = zookeeperConnectionCount
          await copilot.clearChatButton.click()
          const confirmationDialog = page.getByRole('dialog', {
            name: 'Start a new chat?',
          })
          await expect(confirmationDialog).toContainText(
            'This will stop the current Zookeeper response and start a new conversation.'
          )
          await page.getByRole('button', { name: 'Keep current chat' }).click()

          await expect(confirmationDialog).not.toBeVisible()
          await expect(page.getByTestId('ml-request-chat-bubble')).toHaveCount(
            1
          )
          await expect(copilot.clearChatButton).toBeVisible()
          await expect(copilot.placeHolderResponse).toBeVisible()
          expect(zookeeperConnectionCount).toBe(originalConnectionCount)
        })

        await test.step('Start a new chat and keep the old one in the rail', async () => {
          await copilot.clearChatButton.click()
          holdResponses = false
          await page.getByRole('button', { name: 'Start new chat' }).click()
          await expect(copilot.welcomeSection).not.toBeVisible()
          await expect(copilot.welcomeSection).toBeVisible({ timeout: 30_000 })

          await expect(page.getByTestId('ml-request-chat-bubble')).toHaveCount(
            0
          )
          await expect(page.getByTestId('ml-response-chat-bubble')).toHaveCount(
            0
          )
          await expect(copilot.clearChatButton).not.toBeVisible()
          const previousConversation = page
            .getByTestId('zookeeper-conversation-row')
            .filter({ hasText: 'This is a test prompt' })
          await page
            .getByRole('complementary', { name: 'Zookeeper conversations' })
            .hover()
          await expect(previousConversation).toBeVisible()

          await previousConversation.click()
          await expect(
            page.getByTestId('ml-request-chat-bubble')
          ).toContainText('This is a test prompt', { timeout: 30_000 })
        })

        await test.step('Return to Home without a modeling rail', async () => {
          await page.getByRole('link', { name: 'Project Home' }).click()
          await expect(page.getByTestId('home-section')).toBeVisible()
          await expect(
            page
              .getByRole('list', { name: 'Recent conversation summaries' })
              .filter({ hasText: 'This is a test prompt' })
              .first()
          ).toBeVisible()
          await expect(
            page.getByRole('complementary', {
              name: 'Zookeeper conversations',
            })
          ).not.toBeVisible()
        })
      }
    )
  }
)
