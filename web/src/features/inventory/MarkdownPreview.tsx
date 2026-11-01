import type { ReactNode } from 'react'
import styles from './inventory.module.css'

function inlineMarkdown(value: string): ReactNode[] {
  const tokens = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g
  return value
    .split(tokens)
    .filter(Boolean)
    .map((part, index) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={index}>{part.slice(2, -2)}</strong>
      }
      if (part.startsWith('~~') && part.endsWith('~~')) {
        return <del key={index}>{part.slice(2, -2)}</del>
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return <code key={index}>{part.slice(1, -1)}</code>
      }
      if (part.startsWith('*') && part.endsWith('*')) {
        return <em key={index}>{part.slice(1, -1)}</em>
      }
      const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (link) {
        const label = link[1] ?? ''
        const destination = link[2] ?? ''
        try {
          const url = new URL(destination, window.location.href)
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            return (
              <a key={index} href={url.href} rel="noreferrer" target="_blank">
                {label}
              </a>
            )
          }
        } catch {
          return label
        }
        return label
      }
      return part
    })
}

export function MarkdownPreview({ source, emptyText }: { source: string; emptyText: string }) {
  const blocks = source
    .trim()
    .split(/\n\s*\n/)
    .filter(Boolean)
  if (blocks.length === 0) return <p className={styles.markdownPreview}>{emptyText}</p>

  return (
    <div className={styles.markdownPreview}>
      {blocks.map((block, index) => {
        const lines = block.split(/\r?\n/)
        const heading = lines.length === 1 ? lines[0]?.match(/^(#{1,3})\s+(.+)$/) : null
        if (heading) {
          const level = heading[1]?.length ?? 2
          const content = inlineMarkdown(heading[2] ?? '')
          if (level === 1) return <h3 key={index}>{content}</h3>
          if (level === 2) return <h4 key={index}>{content}</h4>
          return <h5 key={index}>{content}</h5>
        }
        if (lines.every((line) => /^\s*[-*]\s+/.test(line))) {
          return (
            <ul key={index}>
              {lines.map((line, itemIndex) => (
                <li key={itemIndex}>{inlineMarkdown(line.replace(/^\s*[-*]\s+/, ''))}</li>
              ))}
            </ul>
          )
        }
        return <p key={index}>{inlineMarkdown(block.replace(/\r?\n/g, ' '))}</p>
      })}
    </div>
  )
}
