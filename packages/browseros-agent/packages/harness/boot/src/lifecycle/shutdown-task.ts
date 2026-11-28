/** Host 资源与诊断后端共享同一套独立期限、取消和迟到拒绝处理。 */
export {
  createShutdownTask,
  type ShutdownTaskResult,
} from '@browseros/harness-observability/shutdown-task'
