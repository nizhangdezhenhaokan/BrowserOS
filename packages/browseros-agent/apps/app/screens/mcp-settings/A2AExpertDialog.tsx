import type {
  A2AExpert,
  RegisterA2AExpert,
} from '@browseros/shared/schemas/a2a-agent'
import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { registrationInput, resolveCardPath } from './a2a-registration'

export function A2AExpertDialog({
  open,
  onOpenChange,
  expert,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  expert: A2AExpert | null
  onSave: (input: RegisterA2AExpert) => Promise<void>
}) {
  const [name, setName] = useState(expert?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(expert?.remote.baseUrl ?? '')
  const [cardPath, setCardPath] = useState<string | undefined>(
    expert?.remote.cardPath,
  )
  const [token, setToken] = useState('')
  const [clearCredentials, setClearCredentials] = useState(false)
  const [legacy, setLegacy] = useState(expert?.remote.legacyCompat ?? false)
  const [origins, setOrigins] = useState(
    expert?.remote.allowedOrigins?.join(', ') ?? '',
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      await onSave(
        registrationInput(
          {
            name,
            baseUrl,
            cardPath,
            token,
            clearCredentials,
            legacy,
            origins,
          },
          expert?.remote,
        ),
      )
      onOpenChange(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败')
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!pending) onOpenChange(value)
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {expert ? '编辑专业智能体' : '注册专业智能体'}
          </DialogTitle>
          <DialogDescription>
            输入智能体服务地址，自动读取名称与专业能力。注册后，GensideAI
            可在智能体模式中调用它。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" aria-busy={pending}>
          <div className="space-y-2">
            <Label htmlFor="a2a-url">智能体 URL</Label>
            <Input
              id="a2a-url"
              type="url"
              required
              autoFocus
              disabled={pending}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://expert.example.com"
            />
            <p className="text-muted-foreground text-xs">
              支持服务地址或以 .json 结尾的 Agent Card 地址。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="a2a-name">名称（可选）</Label>
            <Input
              id="a2a-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              disabled={pending}
              placeholder="默认使用专家名称"
            />
          </div>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer font-medium text-sm">
              认证与高级设置
            </summary>
            <fieldset disabled={pending} className="mt-4 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="a2a-card">Agent Card 路径</Label>
                <Input
                  id="a2a-card"
                  value={resolveCardPath(baseUrl, cardPath)}
                  onChange={(event) => setCardPath(event.target.value)}
                />
                <p className="text-muted-foreground text-xs">
                  如果专家地址已经指向完整 Agent Card，清空此项。
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="a2a-token">Bearer Token（可选）</Label>
                <Input
                  id="a2a-token"
                  type="password"
                  autoComplete="new-password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder={
                    expert?.credentialHeaders.length
                      ? '已保存认证信息；留空保留'
                      : '无需认证时留空'
                  }
                />
              </div>
              {expert?.credentialHeaders.length ? (
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="a2a-clear-credentials">
                    清除已保存的认证信息
                  </Label>
                  <Switch
                    id="a2a-clear-credentials"
                    checked={clearCredentials}
                    onCheckedChange={setClearCredentials}
                  />
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="a2a-origins">额外允许的服务地址（可选）</Label>
                <Input
                  id="a2a-origins"
                  value={origins}
                  onChange={(event) => setOrigins(event.target.value)}
                  placeholder="https://api.expert.example.com"
                />
                <p className="text-muted-foreground text-xs">
                  专家能力接口位于不同域名时填写，多个地址以逗号分隔。本机与内网地址仍需在本地服务中配置白名单。
                </p>
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="a2a-legacy">允许连接 A2A v0.3 专家</Label>
                <Switch
                  id="a2a-legacy"
                  checked={legacy}
                  onCheckedChange={setLegacy}
                />
              </div>
            </fieldset>
          </details>
          {error ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" disabled={pending || !baseUrl.trim()}>
              {pending ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : null}
              {pending ? '正在验证…' : expert ? '保存修改' : '验证并注册'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
