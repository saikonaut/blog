import ExpiryMap from 'expiry-map'
import pMemoize from 'p-memoize'

import { getNotionClient, getNotionDatabaseId } from './notion-api'

type JsonRecord = Record<string, unknown>

interface NotionPage {
  id: string
  object: 'page'
  properties: Record<string, unknown>
  archived?: boolean
  last_edited_time: string
  cover?: unknown
}

export interface NotionBlogPost {
  page: NotionPage
  title: string
  description: string
  slug: string
  author: string
  featured: boolean
  isPublic: boolean
  publishedAt: string
  status: string
  tags: string[]
  lastUpdated: string
  coverUrl?: string
  socialImageUrl?: string
}

export type NotionBlogPostSummary = Omit<NotionBlogPost, 'page'>

export interface NotionBlogPostCard extends NotionBlogPostSummary {
  url: string
}

export function toNotionBlogPostSummary(
  post: NotionBlogPost
): NotionBlogPostSummary {
  const {
    title,
    description,
    slug,
    author,
    featured,
    isPublic,
    publishedAt,
    status,
    tags,
    lastUpdated,
    coverUrl,
    socialImageUrl
  } = post

  return {
    title,
    description,
    slug,
    author,
    featured,
    isPublic,
    publishedAt,
    status,
    tags,
    lastUpdated,
    coverUrl,
    socialImageUrl
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNotionPage(value: unknown): value is NotionPage {
  return (
    isRecord(value) &&
    value.object === 'page' &&
    typeof value.id === 'string' &&
    isRecord(value.properties) &&
    typeof value.last_edited_time === 'string'
  )
}

function getProperty(
  properties: Record<string, unknown>,
  name: string
): JsonRecord | undefined {
  const property = properties[name]
  return isRecord(property) ? property : undefined
}

export function isNotionPagePublic(page: unknown): boolean {
  if (!isRecord(page) || !isRecord(page.properties)) return true

  const property = getProperty(page.properties, 'Public')
  return property?.type !== 'checkbox' || property.checkbox !== false
}

function getText(value: unknown): string {
  if (!Array.isArray(value)) return ''

  return value
    .map((item) => {
      if (!isRecord(item)) return ''
      if (typeof item.plain_text === 'string') return item.plain_text
      if (isRecord(item.text) && typeof item.text.content === 'string') {
        return item.text.content
      }
      return ''
    })
    .join('')
}

function getPropertyText(
  properties: Record<string, unknown>,
  name: string
): string {
  const property = getProperty(properties, name)
  if (!property) return ''

  switch (property.type) {
    case 'title':
      return getText(property.title)
    case 'rich_text':
      return getText(property.rich_text)
    case 'url':
      return typeof property.url === 'string' ? property.url : ''
    case 'files':
      return Array.isArray(property.files)
        ? (property.files
            .map((file) => {
              if (!isRecord(file)) return ''
              const details =
                file.type === 'file'
                  ? file.file
                  : file.type === 'external'
                    ? file.external
                    : undefined
              return isRecord(details) && typeof details.url === 'string'
                ? details.url
                : ''
            })
            .find(Boolean) ?? '')
        : ''
    case 'select': {
      const option = property.select
      return isRecord(option) && typeof option.name === 'string'
        ? option.name
        : ''
    }
    case 'status': {
      const option = property.status
      return isRecord(option) && typeof option.name === 'string'
        ? option.name
        : ''
    }
    case 'people':
      return Array.isArray(property.people)
        ? property.people
            .map((person) =>
              isRecord(person) && typeof person.name === 'string'
                ? person.name
                : ''
            )
            .filter(Boolean)
            .join(', ')
        : ''
    default:
      return ''
  }
}

function getPublishedDate(properties: Record<string, unknown>): string {
  const property = getProperty(properties, 'Published')
  if (!property || property.type !== 'date' || !isRecord(property.date)) {
    return ''
  }

  return typeof property.date.start === 'string' ? property.date.start : ''
}

function isPublic(properties: Record<string, unknown>): boolean {
  const property = getProperty(properties, 'Public')
  return property?.type === 'checkbox' && property.checkbox === true
}

function hasPublishedStatus(properties: Record<string, unknown>): boolean {
  const property = getProperty(properties, 'Status')
  if (!property || !['select', 'status'].includes(String(property.type))) {
    return false
  }

  const value = property.type === 'select' ? property.select : property.status
  return isRecord(value) && value.name === 'Published'
}

function getTags(properties: Record<string, unknown>): string[] {
  const property = getProperty(properties, 'Tags')
  if (
    property?.type !== 'multi_select' ||
    !Array.isArray(property.multi_select)
  ) {
    return []
  }

  return property.multi_select
    .filter(isRecord)
    .map((tag) => (typeof tag.name === 'string' ? tag.name : ''))
    .filter(Boolean)
}

function getCoverUrl(page: NotionPage): string | undefined {
  if (!isRecord(page.cover)) return

  if (page.cover.type === 'external' && isRecord(page.cover.external)) {
    return typeof page.cover.external.url === 'string'
      ? page.cover.external.url
      : undefined
  }

  if (page.cover.type === 'file' && isRecord(page.cover.file)) {
    return typeof page.cover.file.url === 'string'
      ? page.cover.file.url
      : undefined
  }
}

function validateDatabaseSchema(properties: Record<string, unknown>): void {
  const expectedTypes: Record<string, string[]> = {
    Name: ['title'],
    Description: ['rich_text'],
    Slug: ['rich_text', 'url'],
    Author: ['rich_text', 'people'],
    Featured: ['checkbox'],
    Public: ['checkbox'],
    Published: ['date'],
    Status: ['select', 'status'],
    Tags: ['multi_select'],
    'Last Updated': ['date', 'last_edited_time']
  }

  for (const [name, supportedTypes] of Object.entries(expectedTypes)) {
    const property = getProperty(properties, name)
    if (!property || !supportedTypes.includes(String(property.type))) {
      throw new Error(
        `Notion Blog Posts property "${name}" must use one of these types: ${supportedTypes.join(', ')}`
      )
    }
  }
}

function toBlogPost(page: NotionPage): NotionBlogPost | undefined {
  const { properties } = page
  const publishedAt = getPublishedDate(properties)

  if (
    page.archived ||
    !isPublic(properties) ||
    !publishedAt ||
    !hasPublishedStatus(properties)
  ) {
    return
  }

  const updatedProperty = getProperty(properties, 'Last Updated')
  const lastUpdated =
    updatedProperty?.type === 'date' && isRecord(updatedProperty.date)
      ? typeof updatedProperty.date.start === 'string'
        ? updatedProperty.date.start
        : page.last_edited_time
      : page.last_edited_time

  const featuredProperty = getProperty(properties, 'Featured')
  const slug = getPropertyText(properties, 'Slug')
  if (!slug) {
    throw new Error(`Published Notion page "${page.id}" has no Slug value`)
  }

  const title =
    getPropertyText(properties, 'Name') ||
    Object.values(properties)
      .filter(isRecord)
      .filter((property) => property.type === 'title')
      .map((property) => getText(property.title))
      .find(Boolean) ||
    ''

  if (!title) {
    throw new Error(`Published Notion page "${page.id}" has no Name value`)
  }

  return {
    page,
    title,
    description: getPropertyText(properties, 'Description'),
    slug,
    author: getPropertyText(properties, 'Author'),
    featured:
      featuredProperty?.type === 'checkbox' &&
      featuredProperty.checkbox === true,
    isPublic: isPublic(properties),
    publishedAt,
    status: getPropertyText(properties, 'Status'),
    tags: getTags(properties),
    lastUpdated,
    coverUrl: getCoverUrl(page),
    socialImageUrl: getPropertyText(properties, 'Social Image') || undefined
  }
}

async function fetchPublishedPosts(): Promise<NotionBlogPost[]> {
  const client = getNotionClient()
  const databaseId = getNotionDatabaseId()
  const database = await client.databases.retrieve({
    database_id: databaseId
  })
  validateDatabaseSchema(database.properties)
  const pages: NotionPage[] = []
  let cursor: string | undefined

  do {
    const response = await client.databases.query({
      database_id: databaseId,
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    })

    for (const result of response.results) {
      if (isNotionPage(result)) pages.push(result)
    }

    if (response.has_more && !response.next_cursor) {
      throw new Error('Notion database pagination returned no next cursor')
    }

    cursor = response.next_cursor ?? undefined
  } while (cursor)

  return pages
    .map(toBlogPost)
    .filter((post): post is NotionBlogPost => !!post)
    .toSorted(
      (a, b) =>
        new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
    )
}

export const getPublishedPosts = pMemoize(fetchPublishedPosts, {
  cache: new ExpiryMap(60_000)
})
