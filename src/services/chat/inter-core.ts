/** Pure, testable guards shared by automatic compaction and its status UI. */
export const MIN_REDUCTION = 0.8
export const TARGET_REDUCTION = 0.9
export const MAX_SUMMARY_TOKENS = 8000
export const outputBudget = (before: number, retry = false) => Math.max(0, Math.min(MAX_SUMMARY_TOKENS, Math.floor(before * (retry ? 0.05 : 0.1))))
export const reduction = (before: number, after: number) => before > 0 ? 1 - after / before : 0
export const verifyReduction = (before: number, after: number) => {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0 || after < 0 || after > Math.floor(before * 0.2) || after > MAX_SUMMARY_TOKENS) {
    throw new Error(`压缩率不足或摘要超限：${before} → ${after}（本地估算 tokens，至少减少 80%，摘要最多 8000）`)
  }
}
export const verifyRequest = (before: number, after: number, limit: number) => {
  if (!Number.isFinite(before) || !Number.isFinite(after) || after >= before) throw new Error(`下一次请求未实际缩小：${before} → ${after}（预估 tokens）`)
  if (after < 0 || !(limit > 0)) throw new Error('无效的请求长度或触发线')
  if (after >= limit) throw new Error(`压缩后仍超过安全触发线：${after} / ${limit}（预估 tokens）`)
}
export const parseEvents = (raw: string, length: number): { round: number; event: string }[] => {
  const v: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))
  if (!Array.isArray(v)) throw new Error('事件筛选返回格式错误：需要 JSON 数组')
  const used = new Set<number>()
  return v.map(x => {
    if (!x || !Number.isInteger(x.round) || x.round < 1 || x.round > length || used.has(x.round) || typeof x.event !== 'string' || !x.event.trim()) throw new Error('事件筛选返回无效或重复轮次')
    used.add(x.round)
    return {round: x.round, event: x.event.trim()}
  }).sort((a,b)=>a.round-b.round)
}

/** No arbitrary cumulative limit: validate the NEW contribution independently. */
export const incrementalBudget = (before:number,retry=false) => Math.max(0,Math.floor(before*(retry?0.05:0.1)))
export const verifyIncrementalReduction = (before:number,after:number) => {
  if(!Number.isFinite(before)||!Number.isFinite(after)||before<=0||after<0||after>Math.floor(before*0.2)) throw new Error(`新增内容压缩率不足：${before} → ${after}（估算 tokens，至少减少 80%）`)
}
export const appendEventSummary = (old:string, fresh:string) => fresh ? (old ? old+'\n'+fresh : fresh) : old
