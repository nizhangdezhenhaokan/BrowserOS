/** 验证手动重试和迟到结果隔离，不再包含登录或自动恢复流程。 */
import assert from "node:assert/strict";
import test from "node:test";
import { AnalysisRecovery } from "../../src/analysis-recovery";

test("同步锁拒绝重复点击，完成后允许显式重试", () => {
  const guard = new AnalysisRecovery();
  const first = guard.beginRun()!;
  assert.equal(guard.beginRun(), null);
  guard.finishRun(first);
  const retry = guard.beginRun()!;
  assert.notEqual(retry, first);
  assert.equal(guard.accepts(first), false);
  assert.equal(guard.accepts(retry), true);
});
test("取消立即拒绝结果，但等待原执行结束后才释放锁", () => {
  const guard = new AnalysisRecovery();
  const first = guard.beginRun()!;
  guard.cancelRun();
  assert.equal(guard.accepts(first), false);
  assert.equal(guard.beginRun(), null);
  guard.finishRun(first);
  assert.ok(guard.beginRun());
});
test("离开后旧结果和旧完成通知不能覆盖新执行", () => {
  const guard = new AnalysisRecovery();
  const first = guard.beginRun()!;
  guard.invalidate();
  const next = guard.beginRun()!;
  guard.finishRun(first);
  assert.equal(guard.accepts(first), false);
  assert.equal(guard.accepts(next), true);
  assert.equal(guard.beginRun(), null);
});
