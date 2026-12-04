import { Client } from '@notionhq/client'
import { NotionCompatAPI } from 'notion-compat'
import { parsePageId } from 'notion-utils'

type ClientOptions = NonNullable<ConstructorParameters<typeof Client>[0]>
type NotionFetch = NonNullable<ClientOptions['fetch']>
type CompatiblePageGraph = Awaited<ReturnType<NotionCompatAPI['resolvePage']>>
type CompatibleChildren = Awaited<
  ReturnType<NotionCompatAPI['getAllBlockChildren']>
>
type NotionBlock = Awaited<
  ReturnType<InstanceType<typeof Client>['blocks']['retrieve']>
>
type FullNotionBlock = Extract<NotionBlock, { type: string }>

function isFullNotionBlock(block: NotionBlock): block is FullNotionBlock {
  return 'type' in block
}

let client: Client | undefined
let compatApi: StrictNotionCompatAPI | undefined
let requestTail = Promise.resolve()
let lastRequestAt = 0

class StrictNotionCompatAPI extends NotionCompatAPI {
  override async getAllBlockChildren(
    blockId: string
  ): Promise<CompatibleChildren> {
    const blocks: CompatibleChildren = []
    let cursor: string | undefined

    do {
      const response = await this.client.blocks.children.list({
        block_id: blockId,
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {})
      })
      blocks.push(...response.results)

      if (response.has_more && !response.next_cursor) {
        throw new Error(
          `Notion block pagination returned no next cursor for "${blockId}"`
        )
      }

      cursor = response.next_cursor ?? undefined
    } while (cursor)

    return blocks
  }

  override async resolvePage(
    rootBlockId: string
  ): Promise<CompatiblePageGraph> {
    const blockMap: CompatiblePageGraph['blockMap'] = {}
    const blockChildrenMap: CompatiblePageGraph['blockChildrenMap'] = {}
    const pageMap: CompatiblePageGraph['pageMap'] = {}
    const parentMap: CompatiblePageGraph['parentMap'] = {}
    const pendingBlockIds = new Set<string>()
    const resolvedBlockIds = new Set<string>()

    const getBlock = async (blockId: string): Promise<FullNotionBlock> => {
      const existingBlock = blockMap[blockId]
      if (existingBlock && isFullNotionBlock(existingBlock))
        return existingBlock

      const block = await this.client.blocks.retrieve({ block_id: blockId })
      if (!isFullNotionBlock(block)) {
        throw new Error(
          `Notion returned an incomplete block response for "${blockId}"`
        )
      }

      blockMap[blockId] = block
      return block
    }

    const processBlock = async (blockId: string): Promise<void> => {
      if (
        !blockId ||
        pendingBlockIds.has(blockId) ||
        resolvedBlockIds.has(blockId)
      ) {
        return
      }

      pendingBlockIds.add(blockId)
      try {
        const block = await getBlock(blockId)
        if (block.type === 'child_page') {
          const page = await this.client.pages.retrieve({
            page_id: blockId
          })
          pageMap[blockId] = page

          if ('parent' in page && page.parent?.type === 'page_id') {
            parentMap[blockId] = page.parent.page_id
          } else if ('parent' in page && page.parent?.type === 'database_id') {
            parentMap[blockId] = page.parent.database_id
          }

          if (blockId !== rootBlockId) {
            resolvedBlockIds.add(blockId)
            return
          }
        }

        const children = await this.getAllBlockChildren(blockId)
        blockChildrenMap[blockId] = children.map(({ id }) => id)

        if (
          block.has_children &&
          block.type !== 'child_database' &&
          children.length === 0
        ) {
          throw new Error(
            `Notion returned no children for block "${blockId}" marked as having children`
          )
        }

        for (const child of children) {
          if (isFullNotionBlock(child)) {
            blockMap[child.id] = child
          }

          const childBlock = await getBlock(child.id)
          parentMap[child.id] = blockId

          if (childBlock.has_children && childBlock.type !== 'child_database') {
            await processBlock(child.id)
          }
        }

        resolvedBlockIds.add(blockId)
      } finally {
        pendingBlockIds.delete(blockId)
      }
    }

    await processBlock(rootBlockId)
    return { blockMap, blockChildrenMap, pageMap, parentMap }
  }
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function getRetryDelay(response: Response, retry: number): number {
  const retryAfter = response.headers.get('retry-after')
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)

    const dateDelay = Date.parse(retryAfter) - Date.now()
    if (Number.isFinite(dateDelay)) return Math.max(0, dateDelay)
  }

  return 1000 * 2 ** retry
}

const notionFetch: NotionFetch = async (url, init) => {
  const request = requestTail.then(async () => {
    for (let retry = 0; ; retry += 1) {
      const interval = 350 - (Date.now() - lastRequestAt)
      if (interval > 0) await wait(interval)
      lastRequestAt = Date.now()

      const response = await fetch(url, {
        method: init?.method,
        headers: init?.headers,
        body: init?.body
      })

      const retryable =
        response.status === 429 ||
        [500, 502, 503, 504].includes(response.status)
      if (!retryable || retry >= 3) return response

      const retryDelay = getRetryDelay(response, retry)
      if (retryDelay > 20_000) return response

      await response.body?.cancel()
      await wait(retryDelay)
    }
  })

  requestTail = request.then(
    () => undefined,
    () => undefined
  )

  return request
}

export function getNotionClient(): Client {
  if (!client) {
    const auth = process.env.NOTION_API_KEY
    if (!auth) {
      throw new Error('Missing required environment variable NOTION_API_KEY')
    }

    client = new Client({ auth, fetch: notionFetch })
  }

  return client
}

export function getNotionDatabaseId(): string {
  const rawDatabaseId = process.env.NOTION_DATABASE_ID
  const databaseId = rawDatabaseId
    ? parsePageId(rawDatabaseId, { uuid: false })
    : undefined

  if (!databaseId) {
    throw new Error(
      'Missing or invalid environment variable NOTION_DATABASE_ID'
    )
  }

  return databaseId
}

export const notion = {
  async getPage(pageId: string) {
    compatApi ??= new StrictNotionCompatAPI(getNotionClient())
    const recordMap = await compatApi.getPage(pageId)
    if (!recordMap) {
      throw new Error(`Notion returned no record map for page "${pageId}"`)
    }

    return recordMap
  }
}
