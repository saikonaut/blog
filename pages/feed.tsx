import type { GetServerSideProps } from 'next'
import RSS from 'rss'

import * as config from '@/lib/config'
import { getSiteMap } from '@/lib/get-site-map'
import { getSocialImageUrl } from '@/lib/get-social-image-url'
import { getPublishedPosts } from '@/lib/notion-posts'

export const getServerSideProps: GetServerSideProps = async ({ req, res }) => {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('Content-Type', 'application/json')
    res.write(JSON.stringify({ error: 'method not allowed' }))
    res.end()
    return { props: {} }
  }

  const siteMap = await getSiteMap()
  const posts = await getPublishedPosts()
  const ttlMinutes = 1
  const ttlSeconds = ttlMinutes * 60

  const feed = new RSS({
    title: config.name,
    site_url: config.host,
    feed_url: `${config.host}/feed.xml`,
    language: config.language,
    ttl: ttlMinutes
  })

  const pagePathById = new Map(
    Object.entries(siteMap.canonicalPageMap).map(([path, pageId]) => [
      pageId,
      path
    ])
  )

  for (const post of posts) {
    const pageId = post.page.id
    const path = pagePathById.get(pageId)
    if (!path) {
      throw new Error(`Notion blog post "${pageId}" has no canonical URL`)
    }

    const title = post.title || config.name
    const description = post.description || config.description
    const url = `${config.host}/${path}`
    const date = new Date(post.lastUpdated || post.publishedAt)
    const socialImageUrl =
      post.socialImageUrl || post.coverUrl || getSocialImageUrl(pageId)

    feed.item({
      title,
      url,
      date,
      description,
      enclosure: socialImageUrl
        ? {
            url: socialImageUrl,
            type: 'image/jpeg'
          }
        : undefined
    })
  }

  const feedText = feed.xml({ indent: true })

  res.setHeader(
    'Cache-Control',
    `public, max-age=${ttlSeconds}, stale-while-revalidate=${ttlSeconds}`
  )
  res.setHeader('Content-Type', 'text/xml; charset=utf-8')
  res.write(feedText)
  res.end()

  return { props: {} }
}

export default function noop() {
  return null
}
