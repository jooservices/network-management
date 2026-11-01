import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { MarkdownPreview } from './MarkdownPreview'

it('renders safe Markdown and treats raw HTML and unsafe links as text', () => {
  render(
    <MarkdownPreview
      source={
        '## Notes\n\n**Bold** and `code`.\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1))'
      }
      emptyText="No notes"
    />,
  )

  expect(screen.getByRole('heading', { name: 'Notes', level: 4 })).toBeVisible()
  expect(screen.getByText('Bold', { selector: 'strong' })).toBeVisible()
  expect(screen.getByText('code', { selector: 'code' })).toBeVisible()
  expect(screen.getByText('<script>alert(1)</script>')).toBeVisible()
  expect(screen.queryByRole('link', { name: 'unsafe' })).not.toBeInTheDocument()
  expect(document.querySelector('script')).toBeNull()
})
