/** 将浏览器配置读取与模型请求分离，业务及测试只依赖统一快照接口。 */
import type { AiConfig } from "./types";

export interface AiConfigSnapshot {
  readonly config: AiConfig;
  /** 内容摘要仅用于判断配置变化，不作为认证信息或前端展示内容。 */
  readonly version: string;
  readonly source: string;
}

export interface AiConfigSource {
  load(): Promise<AiConfigSnapshot>;
}
