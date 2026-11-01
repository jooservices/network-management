export type LayoutPreset = 'layered' | 'force'

export type LayoutRequest = {
  id: number
  preset: LayoutPreset
  nodes: { id: string; group: string }[]
  edges: { id: string; a: string; b: string }[]
}

export type LayoutResponse = {
  id: number
  positions?: Record<string, { x: number; y: number }>
  error?: string
}
