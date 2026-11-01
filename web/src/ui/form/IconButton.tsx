import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from '@/ui/cn'
import { Button, type ButtonVariant } from './Button'
import styles from './controls.module.css'

type IconButtonProps = {
  label: string
  children: ReactNode
  variant?: ButtonVariant
  size?: 'md' | 'sm'
  loading?: boolean
  disabled?: boolean
  disabledReason?: string
  ref?: Ref<HTMLButtonElement>
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled' | 'children' | 'aria-label'>

export function IconButton({ label, className, children, ...rest }: IconButtonProps) {
  return (
    <Button {...rest} aria-label={label} className={cn(styles.iconBtn, className)}>
      {children}
    </Button>
  )
}
