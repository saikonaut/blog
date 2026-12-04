import Image from 'next/legacy/image'
import Link from 'next/link'

import type { NotionBlogPostCard } from '@/lib/notion-posts'

export function NotionBlogPosts({ posts }: { posts: NotionBlogPostCard[] }) {
  if (!posts.length) return null

  return (
    <section className='notion-collection' aria-label='Blog posts'>
      <div className='notion-collection-header'>
        <h2 className='notion-collection-header-title'>Blog Posts</h2>
      </div>
      <div className='notion-gallery-grid'>
        {posts.map((post) => (
          <Link
            className='notion-collection-card'
            href={post.url}
            key={post.url}
          >
            {post.coverUrl && (
              <div
                className='notion-collection-card-cover'
                style={{ height: 200, position: 'relative' }}
              >
                <Image
                  src={post.coverUrl}
                  alt={post.title}
                  layout='fill'
                  objectFit='cover'
                  unoptimized
                />
              </div>
            )}
            <div className='notion-collection-card-body'>
              <h3 className='notion-page-title-text'>{post.title}</h3>
              {post.description && (
                <p className='notion-property-text'>{post.description}</p>
              )}
              <div className='notion-collection-card-property'>
                {post.author}
                {post.author && ' · '}
                {new Date(post.publishedAt).toLocaleDateString('en', {
                  dateStyle: 'long',
                  timeZone: 'UTC'
                })}
              </div>
              {post.featured && (
                <div className='notion-collection-card-property'>Featured</div>
              )}
              {post.tags.length > 0 && (
                <div className='notion-collection-card-property'>
                  {post.tags.join(', ')}
                </div>
              )}
            </div>
          </Link>
        ))}
      </div>
    </section>
  )
}
