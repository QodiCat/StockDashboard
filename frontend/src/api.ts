export type Row = Record<string, unknown>
export type Envelope<T> = { data: T | null; status: string; error?: string; source?: string; data_time?: string; trade_date?: string; available_at?: string; is_final?: boolean; logs?: Row[]; busy?: boolean }
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<Envelope<T>> {
  const response = await fetch(`/api/v1/${path}`, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '请求失败，请检查参数或服务状态')
  return result
}
export function fmt(value: unknown, unit = ''): string {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (unit === 'money') return Math.abs(value) >= 1e12 ? `${(value / 1e12).toFixed(2)} 万亿` : `${(value / 1e8).toFixed(2)} 亿`
  if (unit === 'ratio') return `${(value * 100).toFixed(1)}%`
  return `${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${unit}`
}
export function time(value?: string) { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '等待采集' }
