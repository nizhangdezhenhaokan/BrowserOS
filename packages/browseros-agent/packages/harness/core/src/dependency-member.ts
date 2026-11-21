/** 方法从原实例捕获，保留 this；不读取额外资源字段、getter 或 dispose。 */
export function readDependencyMember(input: object, name: string): unknown {
  for (
    let current: object | null = input;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    const field = Object.getOwnPropertyDescriptor(current, name)
    if (!field) continue
    if (!Object.hasOwn(field, 'value'))
      throw new Error('Core 依赖不能使用访问器')
    return field.value
  }
  throw new Error('Core 依赖缺少必需成员')
}

/** 固定可信依赖的方法并保留原接收者，执行等待期间不改读方法。 */
export function bindDependencyMethod<
  T extends object,
  K extends keyof T & string,
>(receiver: T, name: K): T[K] {
  const member = readDependencyMember(receiver, name)
  if (typeof member !== 'function') throw new Error('Core 依赖成员必须是方法')
  return ((...args: unknown[]) => Reflect.apply(member, receiver, args)) as T[K]
}
