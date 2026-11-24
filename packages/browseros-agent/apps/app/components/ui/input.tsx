import type * as React from 'react'

import { cn } from '@/lib/utils'

export const taskFormInputClass =
  'w-full rounded-lg border-slate-200 bg-slate-50 px-3 text-xs shadow-none placeholder:text-slate-400 focus:bg-white focus-visible:border-blue-500 focus-visible:ring-0 dark:border-slate-700 dark:bg-slate-950 dark:focus:bg-slate-950 dark:focus-visible:border-blue-500'

/**
 * @public
 */
function Input({
  className,
  type,
  nativeSelection = false,
  ...props
}: React.ComponentProps<'input'> & { nativeSelection?: boolean }) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs outline-none transition-[color,box-shadow] file:inline-flex file:h-7 file:border-0 file:bg-transparent file:font-medium file:text-foreground file:text-sm placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30',
        !nativeSelection &&
          'selection:bg-primary selection:text-primary-foreground',
        'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
