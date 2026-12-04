import ExpiryMap from 'expiry-map'
import { getBlockValue, parsePageId, uuidToId } from 'notion-utils'
import pMap from 'p-map'
import pMemoize from 'p-memoize'

import type * as types from './types'
import * as config from './config'
import { getCanonicalPageId } from './get-canonical-page-id'
import { getNotionClient, notion } from './notion-api'
import { getPublishedPosts, isNotionPagePublic } from './notion-posts'

const uuid = !!config.includeNotionIdInUrls

export async function getSiteMap(): Promise<types.SiteMap> {
  return getSiteMapCached()
}

const getSiteMapCached = pMemoize(getSiteMapImpl, {
  cache: new ExpiryMap(60_000)
})

async function getSiteMapImpl(): Promise<types.SiteMap> {
  const posts = await getPublishedPosts()
  const blogPostIds = posts.map(({ page }) => page.id)
  const blogPostIdSet = new Set(blogPostIds)
  const rootPageId = config.rootNotionPageId
  const rootRecordMap = await notion.getPage(rootPageId)
  const rootChildPageIds = await getRootChildPageIds(rootPageId)
  const navigationPageIds = (config.navigationLinks || [])
    .map((link) => link?.pageId)
    .filter((pageId): pageId is string => !!pageId)
    .map((pageId) => parsePageId(pageId, { uuid: true }) || pageId)
  const pageIds = [
    ...new Set([
      ...rootChildPageIds,
      ...navigationPageIds,
      ...Object.values(config.pageUrlOverrides).map(
        (pageId) => parsePageId(pageId, { uuid: true }) || pageId
      ),
      ...Object.values(config.pageUrlAdditions).map(
        (pageId) => parsePageId(pageId, { uuid: true }) || pageId
      )
    ])
  ].filter(
    (pageId) =>
      pageId !== rootPageId && !blogPostIdSet.has(pageId)
  )

  const pageRecords = await pMap(
    pageIds,
    async (pageId) => [pageId, await notion.getPage(pageId)] as const,
    { concurrency: 2 }
  )

  const pageMap: types.PageMap = {
    [rootPageId]: rootRecordMap
  }

  for (const [pageId, recordMap] of pageRecords) {
    const block = getBlockValue(recordMap.block[pageId])
    if (!block) {
      throw new Error(`Notion returned no page block for "${pageId}"`)
    }

    const rawPage = (
      recordMap as typeof recordMap & { raw?: { page?: unknown } }
    ).raw?.page
    if (isNotionPagePublic(rawPage)) {
      pageMap[pageId] = recordMap
    }
  }

  const canonicalPageMap: types.CanonicalPageMap = {}

  for (const [pageId, recordMap] of Object.entries(pageMap)) {
    if (pageId === rootPageId) continue
    if (!recordMap) {
      throw new Error(`Notion returned no record map for page "${pageId}"`)
    }

    const override =
      config.inversePageUrlOverrides[
        parsePageId(pageId, { uuid: false }) || pageId
      ]
    const canonicalPageId =
      override ||
      getCanonicalPageId(pageId, recordMap, { uuid })
    if (!canonicalPageId) continue

    if (canonicalPageMap[canonicalPageId]) {
      console.warn('Duplicate canonical Notion URL', {
        canonicalPageId,
        pageId,
        existingPageId: canonicalPageMap[canonicalPageId]
      })
      continue
    }

    canonicalPageMap[canonicalPageId] = pageId
  }

  for (const post of posts) {
    const pageId = post.page.id
    const override =
      config.inversePageUrlOverrides[
        parsePageId(pageId, { uuid: false }) || pageId
      ]
    const canonicalPageId =
      override ||
      (uuid ? `${post.slug}-${uuidToId(pageId)}` : post.slug)

    if (canonicalPageMap[canonicalPageId]) {
      console.warn('Duplicate canonical Notion URL', {
        canonicalPageId,
        pageId,
        existingPageId: canonicalPageMap[canonicalPageId]
      })
      continue
    }

    canonicalPageMap[canonicalPageId] = pageId
  }

  return {
    site: config.site,
    pageMap,
    canonicalPageMap,
    blogPostIds
  }
}

async function getRootChildPageIds(rootPageId: string): Promise<string[]> {
  const pageIds = new Set<string>()
  const client = getNotionClient()
  let cursor: string | undefined

  do {
    const response = await client.blocks.children.list({
      block_id: rootPageId,
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    })

    for (const block of response.results) {
      if ('type' in block && block.type === 'child_page') {
        pageIds.add(block.id)
      }
    }

    if (response.has_more && !response.next_cursor) {
      throw new Error('Notion root-page pagination returned no next cursor')
    }

    cursor = response.next_cursor ?? undefined
  } while (cursor)

  return [...pageIds]
}
