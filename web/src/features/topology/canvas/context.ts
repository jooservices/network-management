import { createContext, useContext } from 'react'

export type CanvasActions = {
  toggleGroup: (name: string) => void
}

export const CanvasActionsContext = createContext<CanvasActions>({ toggleGroup: () => undefined })

export function useCanvasActions(): CanvasActions {
  return useContext(CanvasActionsContext)
}
