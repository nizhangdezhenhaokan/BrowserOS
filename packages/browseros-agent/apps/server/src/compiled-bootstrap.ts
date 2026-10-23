// 先安装 Native Addon（原生扩展模块）的加载保护机制，再启动 BrowserOS Server。
// 虽然只有三行代码，但它涉及一个重要的设计：在服务器加载业务模块之前，先完成运行环境的安全初始化。
import { installNativeAddonGuard } from './lib/native-addon-guard'

installNativeAddonGuard()
await import('./index')
