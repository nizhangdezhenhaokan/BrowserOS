import type {
  A2AExpert,
  RegisterA2AExpert,
} from '@browseros/shared/schemas/a2a-agent'
import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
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
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [cardPath, setCardPath] = useState('/.well-known/agent-card.json')
  const [token, setToken] = useState('')
  const [clearCredentials, setClearCredentials] = useState(false)
  const [legacy, setLegacy] = useState(false)
  const [origins, setOrigins] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    setName(expert?.name ?? '')
    setBaseUrl(expert?.remote.baseUrl ?? '')
    setCardPath(expert?.remote.cardPath ?? '/.well-known/agent-card.json')
    setLegacy(expert?.remote.legacyCompat ?? false)
    setOrigins(expert?.remote.allowedOrigins?.join(', ') ?? '')
    setToken('')
    setClearCredentials(false)
    setError(null)
  }, [open, expert])
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      const bearer = token.trim().replace(/^Bearer\s+/i, '')
      await onSave({
        name: name.trim() || undefined,
        baseUrl: baseUrl.trim(),
        cardPath: cardPath.trim(),
        legacyCompat: legacy,
        allowedOrigins: origins
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        headers: bearer
          ? { Authorization: `Bearer ${bearer}` }
          : clearCredentials
            ? {}
            : undefined,
      })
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
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {expert ? '编辑 A2A 专家智能体' : '添加 A2A 专家智能体'}
          </DialogTitle>
          <DialogDescription>
            保存时会发现并验证专家能力。启用后，GensideAI 可以按任务需要调用它。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="a2a-name">名称（可选）</Label>
            <Input
              id="a2a-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              placeholder="默认使用专家名称"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="a2a-url">专家地址</Label>
            <Input
              id="a2a-url"
              type="url"
              required
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://expert.example.com"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="a2a-card">Agent Card 路径</Label>
            <Input
              id="a2a-card"
              value={cardPath}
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
          {error ? (
            <Alert variant="destructive">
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
              {pending ? '验证并保存中…' : '验证并保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
