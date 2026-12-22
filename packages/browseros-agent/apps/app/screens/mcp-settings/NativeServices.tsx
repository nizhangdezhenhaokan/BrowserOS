import { ServiceCatalogPanel } from '@browseros/harness-client-ui/services'
import { SlotErrorBoundary } from '@browseros/harness-client-ui/slots'
import { watchHarnessServices } from '@/lib/browseros/harness-services'

export function NativeServices() {
  return (
    <section
      className="rounded-xl border bg-card p-4"
      aria-label="当前 Profile 的原生服务"
    >
      <SlotErrorBoundary fallback={<p>原生服务暂时无法显示。</p>}>
        <ServiceCatalogPanel watch={watchHarnessServices} />
      </SlotErrorBoundary>
      <p className="mt-2 text-muted-foreground text-sm">
        仅显示当前浏览器身份获准的服务。下方旧版工具与技能使用独立设置。
      </p>
    </section>
  )
}
