/** 仅供装配引用。Profile 只能选择这些固定入口，不能替换其工厂。 */
export const outlinePlugin = Object.freeze({
  pluginId: 'browseros.page-outline',
  version: '1',
  side: 'host',
  apiVersion: 1,
  displayName: '网页提纲',
  requires: Object.freeze(['browser.snapshot']),
} as const)
export const optionalPlugins = Object.freeze([outlinePlugin])
