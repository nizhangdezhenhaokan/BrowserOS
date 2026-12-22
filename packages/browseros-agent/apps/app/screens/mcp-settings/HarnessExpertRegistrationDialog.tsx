import { ExpertRegistrationPanel } from '@browseros/harness-client-ui/expert-registration'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { harnessExpertRegistration } from '@/lib/browseros/harness-expert-registration'
import './harness-expert-registration.css'

/** 入口本身不取票。只向 Host 提交用户选定的受信候选及原批次。 */
export function HarnessExpertRegistrationDialog({
  disabled = false,
}: {
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        注册
      </Button>
      {open && (
        <ExpertRegistrationPanel
          actions={harnessExpertRegistration}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
