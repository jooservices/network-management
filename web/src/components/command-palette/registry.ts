export type RegisteredCommand = {
  id: string
  label: string
  permission: string
  run: () => void
}

const commands = new Map<string, RegisteredCommand>()
const listeners = new Set<() => void>()
let snapshot: readonly RegisteredCommand[] = []

function emit(): void {
  snapshot = [...commands.values()]
  for (const listener of listeners) listener()
}

export function registerCommand(command: RegisteredCommand): () => void {
  commands.set(command.id, command)
  emit()
  return () => {
    if (commands.get(command.id) === command) {
      commands.delete(command.id)
      emit()
    }
  }
}

export function readCommands(): readonly RegisteredCommand[] {
  return snapshot
}

export function subscribeCommands(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
