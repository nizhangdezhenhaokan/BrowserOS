import { ArrowLeft } from 'lucide-react'
import type { FC } from 'react'
import { Link, Outlet } from 'react-router'
import { Button } from '@/components/ui/button'
import { RpcClientProvider } from '@/lib/rpc/RpcClientProvider'

export const StandalonePageLayout: FC = () => (
  <RpcClientProvider>
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <nav
          aria-label="页面导航"
          className="mx-auto flex h-14 max-w-4xl items-center px-4 sm:px-6 lg:px-8"
        >
          <Button asChild variant="ghost" size="sm">
            <Link to="/home">
              <ArrowLeft className="size-4" />
              返回首页
            </Link>
          </Button>
        </nav>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
        <Outlet />
      </main>
    </div>
  </RpcClientProvider>
)
