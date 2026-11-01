import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Combobox } from '@/ui/form/Combobox'
import { CopyButton } from '@/ui/form/CopyButton'
import { DeviceForm } from '@/ui/form/DeviceForm'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { RadioGroup } from '@/ui/form/RadioGroup'
import { Select } from '@/ui/form/Select'
import { Switch } from '@/ui/form/Switch'
import { Textarea } from '@/ui/form/Textarea'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'
import { Drawer } from '@/ui/overlay/Drawer'
import { Tabs } from '@/ui/overlay/Tabs'
import { Tooltip } from '@/ui/overlay/Tooltip'
import styles from './gallery.module.css'
import { loadCatalog } from './catalog'

export function ComponentsGallery() {
  const { t } = useTranslation('ui')
  const [enabled, setEnabled] = useState(true)
  const [maintenance, setMaintenance] = useState(false)
  const [contact, setContact] = useState('email')
  const [model, setModel] = useState<string | null>(null)
  const [zone, setZone] = useState('lab')
  const [tab, setTab] = useState('overview')
  const [dialog, setDialog] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [saved, setSaved] = useState(false)

  return (
    <article className={styles.page} data-testid="ui-gallery">
      <h1>{t('gallery.componentsTitle')}</h1>
      <p className={styles.intro}>{t('gallery.componentsIntro')}</p>
      <p className={styles.links}>
        <Link to="/_ui/inventory">{t('gallery.inventoryLink')}</Link>
      </p>

      <section className={styles.section}>
        <h2>{t('gallery.buttons')}</h2>
        <div className={styles.row}>
          <Button variant="primary">{t('gallery.primary')}</Button>
          <Button>{t('gallery.secondary')}</Button>
          <Button variant="danger">{t('gallery.danger')}</Button>
          <Button variant="ghost">{t('gallery.ghost')}</Button>
          <Button variant="primary" loading>
            {t('gallery.loadingButton')}
          </Button>
          <Button variant="danger" disabledReason={t('gallery.permissionName')}>
            {t('gallery.disabledButton')}
          </Button>
          <CopyButton value={t('gallery.copyValue')} label={t('gallery.copyLabel')} />
          <Tooltip content={t('gallery.tooltip')}>
            <Button variant="ghost">{t('gallery.helpLabel')}</Button>
          </Tooltip>
        </div>
      </section>

      <section className={styles.section}>
        <h2>{t('gallery.fields')}</h2>
        <div className={styles.grid}>
          <Field
            label={t('gallery.email')}
            hint={t('gallery.help')}
            error={t('gallery.emailError')}
          >
            <Input value="not-an-email" onChange={() => undefined} autoComplete="off" />
          </Field>
          <Field label={t('device.notes')}>
            <Textarea
              disabled
              disabledReason="node.write"
              value=""
              placeholder={t('gallery.notesPlaceholder')}
              onChange={() => undefined}
            />
          </Field>
          <Field label={t('device.zone')}>
            <Select
              value={zone}
              onChange={(event) => setZone(event.target.value)}
              options={[
                { value: 'lab', label: t('zones.lab') },
                { value: 'workstations', label: t('zones.workstations') },
                { value: 'servers', label: t('zones.servers') },
                { value: 'remote', label: t('zones.remote') },
              ]}
            />
          </Field>
          <Field label={t('gallery.model')}>
            <Combobox
              value={model}
              placeholder={t('gallery.modelPlaceholder')}
              loadOptions={loadCatalog}
              onChange={(next) => setModel(next)}
            />
          </Field>
        </div>
        <Checkbox
          label={t('gallery.enabled')}
          hint={t('gallery.enabledHint')}
          checked={enabled}
          onChange={setEnabled}
        />
        <Switch
          label={t('gallery.maintenance')}
          checked={maintenance}
          onChange={setMaintenance}
          disabledReason="settings.write"
        />
        <RadioGroup
          name="contact"
          label={t('gallery.contact')}
          value={contact}
          onChange={setContact}
          options={[
            { value: 'email', label: t('gallery.contactEmail') },
            { value: 'none', label: t('gallery.contactNone') },
          ]}
        />
        <DeviceForm
          onSubmit={() => {
            setSaved(true)
          }}
        />
        {saved ? (
          <p className={styles.saved} role="status">
            {t('device.saved')}
          </p>
        ) : null}
      </section>

      <section className={styles.section}>
        <h2>{t('gallery.overlays')}</h2>
        <div className={styles.row}>
          <Button onClick={() => setDialog(true)}>{t('gallery.openDialog')}</Button>
          <Button onClick={() => setDrawer(true)}>{t('gallery.openDrawer')}</Button>
          <Button variant="danger" onClick={() => setConfirm(true)}>
            {t('gallery.openConfirm')}
          </Button>
        </div>
        <Tabs
          label={t('gallery.tabsLabel')}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: t('gallery.tabOverview'), count: 3 },
            { id: 'ports', label: t('gallery.tabPorts'), count: 4 },
          ]}
        >
          {tab === 'ports' ? <p>{t('gallery.portsBody')}</p> : <p>{t('gallery.overviewBody')}</p>}
        </Tabs>
      </section>

      <Dialog open={dialog} title={t('gallery.dialogTitle')} onClose={() => setDialog(false)}>
        <p>{t('gallery.dialogBody')}</p>
      </Dialog>
      <Drawer open={drawer} title={t('gallery.drawerTitle')} onClose={() => setDrawer(false)}>
        <p>{t('gallery.drawerBody')}</p>
      </Drawer>
      <ConfirmDialog
        open={confirm}
        danger
        title={t('gallery.confirmTitle')}
        text={t('gallery.confirmText')}
        detail={t('gallery.confirmDetail')}
        confirmLabel={t('gallery.confirmAction')}
        typedConfirmation={t('gallery.confirmName')}
        onConfirm={() => setConfirm(false)}
        onClose={() => setConfirm(false)}
      />
    </article>
  )
}
