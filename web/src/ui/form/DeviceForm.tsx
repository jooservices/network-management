import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { Button } from './Button'
import { Checkbox } from './Checkbox'
import styles from './controls.module.css'
import { Field } from './field'
import { Input } from './Input'
import { Select } from './Select'
import { Textarea } from './Textarea'

export type DeviceValues = {
  name: string
  zone: string
  notes: string
  acknowledge: boolean
}

export function DeviceForm({
  onSubmit,
}: {
  onSubmit: (values: DeviceValues) => void | Promise<void>
}) {
  const { t } = useTranslation('ui')
  const schema = z.object({
    name: z.string().trim().min(1, t('validation.nameRequired')),
    zone: z.string().min(1, t('validation.zoneRequired')),
    notes: z.string().max(200, t('validation.notesTooLong')),
    acknowledge: z.boolean().refine((value) => value, { message: t('validation.acknowledge') }),
  })
  const form = useForm<DeviceValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', zone: '', notes: '', acknowledge: false },
  })
  const acknowledge = useWatch({ control: form.control, name: 'acknowledge' })
  const errors = form.formState.errors
  const zones = [
    { value: 'lab', label: t('zones.lab') },
    { value: 'workstations', label: t('zones.workstations') },
    { value: 'servers', label: t('zones.servers') },
    { value: 'remote', label: t('zones.remote') },
  ]

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit(async (values) => {
          await onSubmit(values)
        })(event)
      }}
    >
      <Field label={t('device.name')} hint={t('device.nameHint')} error={errors.name?.message}>
        <Input {...form.register('name')} autoComplete="off" />
      </Field>
      <Field label={t('device.zone')} error={errors.zone?.message}>
        <Select
          {...form.register('zone')}
          options={zones}
          placeholder={t('validation.zoneRequired')}
        />
      </Field>
      <Field label={t('device.notes')} optional error={errors.notes?.message}>
        <Textarea {...form.register('notes')} />
      </Field>
      <Checkbox
        label={t('device.acknowledge')}
        checked={acknowledge}
        onChange={(checked) => {
          form.setValue('acknowledge', checked, { shouldValidate: form.formState.isSubmitted })
        }}
      />
      {errors.acknowledge?.message ? (
        <div className={styles.err} role="alert">
          {errors.acknowledge.message}
        </div>
      ) : null}
      <Button type="submit" variant="primary">
        {t('device.save')}
      </Button>
    </form>
  )
}
