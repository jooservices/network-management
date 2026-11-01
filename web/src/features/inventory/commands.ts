import { useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { registerCommand } from '@/components/command-palette/registry'
import { pushToast } from '@/ui/errors/toast'

/** The inventory actions of the command palette; mounted once in the shell so they work from every page. */
export function useInventoryCommands(): void {
  const { t } = useTranslation('inventory')
  const navigate = useNavigate()
  useEffect(() => {
    const removeAdd = registerCommand({
      id: 'inventory.add-node',
      label: t('actionsRegistry.addNode'),
      permission: 'node.write',
      run: () => void navigate({ to: '/inventory', search: { add: '1' } as never }),
    })
    const removeImport = registerCommand({
      id: 'inventory.import',
      label: t('actionsRegistry.import'),
      permission: 'node.write',
      run: () => pushToast('info', t('actions.importUnavailable')),
    })
    return () => {
      removeAdd()
      removeImport()
    }
  }, [navigate, t])
}
