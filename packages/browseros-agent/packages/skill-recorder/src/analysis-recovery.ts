/** 用同步身份标记保护分析操作，取消和离开页面后的迟到结果不能覆盖新状态。 */
export interface AnalysisRun { canceled: boolean; }
export class AnalysisRecovery {
  private current: AnalysisRun | null = null;
  beginRun(): AnalysisRun | null {
    if (this.current) return null;
    return (this.current = { canceled: false });
  }
  isCurrent(run: AnalysisRun): boolean { return this.current === run; }
  accepts(run: AnalysisRun): boolean { return this.isCurrent(run) && !run.canceled; }
  finishRun(run: AnalysisRun): void { if (this.isCurrent(run)) this.current = null; }
  cancelRun(): void { if (this.current) this.current.canceled = true; }
  invalidate(): void { this.cancelRun(); this.current = null; }
}
