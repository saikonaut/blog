import { type ExtendedRecordMap } from 'notion-types'
import { parsePageId } from 'notion-utils'

import type { PageProps } from './types'
import * as acl from './acl'
import { environment, pageUrlAdditions, pageUrlOverrides, site } from './config'
import { db } from './db'
import { getSiteMap } from './get-site-map'
import { getPage } from './notion'
import {
  getPublishedPosts,
  toNotionBlogPostSummary
} from './notion-posts'

export async function resolveNotionPage(
  domain: string,
  rawPageId?: string
): Promise<PageProps> {
  let pageId: string | undefined
  let recordMap: ExtendedRecordMap

  if (rawPageId && rawPageId !== 'index') {
    pageId = parsePageId(rawPageId)!

    if (!pageId) {
      // check if the site configuration provides an override or a fallback for
      // the page's URI
      const override =
        pageUrlOverrides[rawPageId] || pageUrlAdditions[rawPageId]

      if (override) {
        pageId = parsePageId(override)!
      }
    }

    const useUriToPageIdCache = true
    const cacheKey = `uri-to-page-id:${domain}:${environment}:${rawPageId}`
    // TODO: should we use a TTL for these mappings or make them permanent?
    // const cacheTTL = 8.64e7 // one day in milliseconds
    const cacheTTL = 60_000

    if (!pageId && useUriToPageIdCache) {
      try {
        // check if the database has a cached mapping of this URI to page ID
        pageId = await db.get(cacheKey)

        // console.log(`redis get "${cacheKey}"`, pageId)
      } catch (err: any) {
        // ignore redis errors
        console.warn(`redis error get "${cacheKey}"`, err.message)
      }
    }

    if (pageId) {
      const siteMap = await getSiteMap()
      if (
        !siteMap.pageMap[pageId] &&
        !siteMap.blogPostIds.includes(pageId)
      ) {
        return {
          error: {
            message: `Not found "${rawPageId}"`,
            statusCode: 404
          }
        }
      }

      recordMap = await getPage(pageId)
    } else {
      // handle mapping of user-friendly canonical page paths to Notion page IDs
      // e.g., /developer-x-entrepreneur versus /71201624b204481f862630ea25ce62fe
      const siteMap = await getSiteMap()
      pageId = siteMap?.canonicalPageMap[rawPageId]

      if (pageId) {
        // TODO: we're not re-using the page recordMap from siteMaps because it is
        // cached aggressively
        // recordMap = siteMap.pageMap[pageId]

        recordMap = await getPage(pageId)

        if (useUriToPageIdCache) {
          try {
            // update the database mapping of URI to pageId
            await db.set(cacheKey, pageId, cacheTTL)

            // console.log(`redis set "${cacheKey}"`, pageId, { cacheTTL })
          } catch (err: any) {
            // ignore redis errors
            console.warn(`redis error set "${cacheKey}"`, err.message)
          }
        }
      } else {
        // note: we're purposefully not caching URI to pageId mappings for 404s
        return {
          error: {
            message: `Not found "${rawPageId}"`,
            statusCode: 404
          }
        }
      }
    }
  } else {
    pageId = site.rootNotionPageId

    console.log(site)
    recordMap = await getPage(pageId)
  }

  const [siteMap, blogPosts] = await Promise.all([
    getSiteMap(),
    getPublishedPosts()
  ])
  const blogPost = blogPosts.find((post) => post.page.id === pageId)
  const pathsByPageId = new Map(
    Object.entries(siteMap.canonicalPageMap).map(([path, id]) => [id, path])
  )
  const blogPostPath = blogPost ? pathsByPageId.get(pageId) : undefined
  if (blogPost && !blogPostPath) {
    throw new Error(`Notion blog post "${pageId}" has no canonical URL`)
  }

  const props: PageProps = {
    site,
    recordMap,
    pageId,
    blogPost: blogPost
      ? {
          ...toNotionBlogPostSummary(blogPost),
          url: `/${blogPostPath}`
        }
      : undefined,
    blogPosts:
      pageId === site.rootNotionPageId
        ? blogPosts.flatMap((post) => {
            const path = pathsByPageId.get(post.page.id)
            return path
              ? [{ ...toNotionBlogPostSummary(post), url: `/${path}` }]
              : []
          })
        : undefined,
    canonicalPageUrls: Object.fromEntries(
      Object.entries(siteMap.canonicalPageMap).map(([path, id]) => [
        parsePageId(id, { uuid: true }) || id,
        `/${path}`
      ])
    )
  }
  return { ...props, ...(await acl.pageAcl(props)) }
}
