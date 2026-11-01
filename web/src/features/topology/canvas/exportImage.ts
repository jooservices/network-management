import { getNodesBounds, getViewportForBounds, type Node } from '@xyflow/react'
import { toPng, toSvg } from 'html-to-image'

export type ExportKind = 'png' | 'svg'

const IMAGE_W = 1600
const IMAGE_H = 1000

/** Renders every device (not just the visible part) into one image and starts a download. */
export async function exportMap(
  root: HTMLElement,
  nodes: readonly Node[],
  kind: ExportKind,
): Promise<void> {
  const viewport = root.querySelector<HTMLElement>('.react-flow__viewport')
  if (!viewport) throw new Error('viewport missing')
  const bounds = getNodesBounds([...nodes])
  const fitted = getViewportForBounds(bounds, IMAGE_W, IMAGE_H, 0.05, 2, 0.05)
  const background = getComputedStyle(root).backgroundColor
  const options = {
    backgroundColor: background,
    width: IMAGE_W,
    height: IMAGE_H,
    pixelRatio: 1,
    style: {
      width: `${IMAGE_W}px`,
      height: `${IMAGE_H}px`,
      transform: `translate(${fitted.x}px, ${fitted.y}px) scale(${fitted.zoom})`,
    },
    filter: (element: HTMLElement) => !element.classList?.contains('react-flow__minimap'),
  }
  const url = kind === 'png' ? await toPng(viewport, options) : await toSvg(viewport, options)
  const link = document.createElement('a')
  link.download = `topology.${kind}`
  link.href = url
  document.body.append(link)
  link.click()
  link.remove()
}
