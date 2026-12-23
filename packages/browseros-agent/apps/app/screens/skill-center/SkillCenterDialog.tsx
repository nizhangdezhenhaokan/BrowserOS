import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { Skill } from '@/modules/skills/skills.api'

export type SkillCenterAction =
  | { kind: 'new-folder' }
  | { kind: 'delete-folder'; folder: string; count: number }
  | { kind: 'move'; skill: Skill; folder: string }
  | { kind: 'delete-skill'; skill: Skill }

const titles = {
  'new-folder': '新建文件夹',
  'delete-folder': '删除文件夹',
  move: '移动到文件夹',
  'delete-skill': '删除技能',
}

const folderFieldFocus =
  'outline-none focus:border-[#2563eb] focus-visible:border-[#2563eb] focus-visible:ring-0 dark:focus:border-[#2563eb]'

export function SkillCenterDialog({
  action,
  trigger,
  folders,
  onClose,
  onSubmit,
}: {
  action: SkillCenterAction
  trigger: HTMLButtonElement | null
  folders: string[]
  onClose: () => void
  onSubmit: (value: string) => Promise<void>
}) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const deleting =
    action.kind === 'delete-folder' || action.kind === 'delete-skill'

  async function submit() {
    setBusy(true)
    setError('')
    try {
      await onSubmit(value.trim())
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : '操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="gap-4 rounded-xl sm:max-w-[420px]"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const target =
            trigger?.isConnected && !trigger.disabled
              ? trigger
              : document.getElementById('sc-new-folder')
          target?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-base">{titles[action.kind]}</DialogTitle>
          <DialogDescription className={deleting ? undefined : 'sr-only'}>
            {action.kind === 'delete-folder' &&
              `确定删除文件夹“${action.folder}”？${action.count ? `其中的 ${action.count} 个技能将移回全部技能。` : ''}`}
            {action.kind === 'delete-skill' &&
              `确定删除技能“${action.skill.name}”？技能文件夹将移至技能回收目录。`}
            {action.kind === 'new-folder' && '输入用于组织技能的文件夹名称。'}
            {action.kind === 'move' &&
              `请选择“${action.skill.name}”的目标文件夹。`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy) void submit()
          }}
        >
          {action.kind === 'new-folder' && (
            <label htmlFor="skill-folder-name" className="grid gap-2 text-sm">
              文件夹名称
              <Input
                id="skill-folder-name"
                className={`${folderFieldFocus} h-[42px] rounded-lg border-slate-300 bg-white px-3 py-2.5 text-[13px] shadow-none selection:bg-[#2563eb] selection:text-white placeholder:text-slate-400 md:text-[13px] dark:border-slate-700 dark:bg-slate-900`}
                placeholder="请输入文件夹名称"
                maxLength={80}
                required
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
          )}
          {action.kind === 'move' && (
            <label className="grid gap-2 text-sm">
              选择目标文件夹
              <select
                className={`${folderFieldFocus} h-9 rounded-md border bg-background px-3 text-sm`}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              >
                <option value="">
                  {action.folder ? '移出当前文件夹' : '请选择文件夹'}
                </option>
                {folders
                  .filter((folder) => folder !== action.folder)
                  .map((folder) => (
                    <option key={folder} value={folder}>
                      {folder}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant={deleting ? 'destructive' : 'default'}
              className={
                deleting
                  ? undefined
                  : 'bg-blue-600 text-white hover:bg-blue-700'
              }
              disabled={
                busy || (action.kind === 'move' && !action.folder && !value)
              }
            >
              {action.kind === 'new-folder'
                ? '创建'
                : action.kind === 'move'
                  ? '移动'
                  : '确认删除'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
