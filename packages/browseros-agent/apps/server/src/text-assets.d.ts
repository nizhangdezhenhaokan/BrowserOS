// Bun's text loader inlines these skill resources as UTF-8 strings.
declare module '*.md' {
  const content: string
  export default content
}

declare module '*.py' {
  const content: string
  export default content
}

declare module '*.yaml' {
  const content: string
  export default content
}
