// Bun 的 file loader 给 Windows 独立产物嵌入与源码相同的固定模板。
declare module '*.jinja' {
  const path: string
  export default path
}

declare module '*.wasm' {
  const path: string
  export default path
}
