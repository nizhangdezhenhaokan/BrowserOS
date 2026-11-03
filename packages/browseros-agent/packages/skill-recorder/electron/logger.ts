/** 将带时间和模块上下文的日志同时写入控制台与文件，便于排查桌面启动问题。 */
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

// 源码位于 electron，构建产物位于 dist-electron；两者的上级都是项目根目录。
const logDirectory = process.env.SKILL_RECORDER_LOG_DIR
  ? path.resolve(process.env.SKILL_RECORDER_LOG_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "log");
const logFile = path.join(
  logDirectory,
  `runtime-${new Date().toISOString().slice(0, 10)}-${process.pid}.log`,
);

/** 日志文件异常时仍保留控制台诊断，避免日志故障阻止录制功能启动。 */
function writeFileLog(message: string) {
  try {
    mkdirSync(logDirectory, { recursive: true });
    appendFileSync(logFile, `${message}\n`, "utf8");
  } catch (error) {
    console.error(
      `[${new Date().toISOString()}] [logger] 写入日志文件失败`,
      { logFile, error },
    );
  }
}

writeFileLog(
  `[${new Date().toISOString()}] [INFO] [logger] 日志已初始化 ` +
    inspect({ logFile, pid: process.pid, platform: process.platform }),
);

/** 保留异常对象的类型、描述和堆栈，同时为每条记录标明调用模块。 */
export function createLogger(tag: string) {
  const write = (level: "info" | "warn" | "error", args: unknown[]) => {
    const prefix = `[${new Date().toISOString()}] [${level.toUpperCase()}] [${tag}]`;
    console[level](prefix, ...args);
    const details = args.map((value) =>
      typeof value === "string"
        ? value
        : inspect(value, { depth: 6, breakLength: 120 }),
    );
    writeFileLog(`${prefix} ${details.join(" ")}`);
  };

  return {
    info: (...args: unknown[]) => write("info", args),
    warn: (...args: unknown[]) => write("warn", args),
    error: (...args: unknown[]) => write("error", args),
  };
}
