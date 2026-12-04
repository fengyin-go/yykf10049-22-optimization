import type { LocationPointMeta, RouteDraft } from '@/data/types'
import { emptyDraft } from '@/domain/route-draft'

// 路线续填草稿与采样点位元数据分开落盘：刷新/重开浏览器都能恢复，
// 两个标签页之间通过 storage 事件同步，而不是只靠内存缓存。
export const DRAFT_STORAGE_KEY = 'field-sampler:route-drafts'
export const POINT_STORAGE_KEY = 'field-sampler:location-points'
export const FORM_DRAFT_STORAGE_KEY = 'field-sampler:form-drafts'

const SEED_POINTS: LocationPointMeta[] = [
  {
    pointCode: 'X1',
    coord: '30.1230,120.0110',
    altitude: '42m',
    status: '已确认',
    revision: 1,
    aliases: [],
    note: '一号采样点位，坐标已核对',
    corrections: [],
  },
  {
    pointCode: 'X2',
    coord: '30.1800,120.0900',
    altitude: '57m',
    status: '待确认',
    revision: 1,
    aliases: [],
    note: 'R14 终点引用，等待点位确认',
    corrections: [],
  },
  {
    pointCode: 'X3',
    coord: '30.2100,120.1500',
    altitude: '63m',
    status: '草稿',
    revision: 1,
    aliases: ['LOCA-OLD-03'],
    note: '历史点位号 LOCA-OLD-03 仍可识别',
    corrections: [],
  },
  {
    pointCode: 'X9',
    coord: '29.9800,119.8700',
    altitude: '38m',
    status: '已撤回',
    revision: 2,
    aliases: ['X9-OLD'],
    note: '已撤回点位，历史输入命中时提示回原点位重选',
    corrections: [
      {
        pointCode: 'X9',
        fromCoord: '29.9700,119.8600',
        correctedCoord: '29.9800,119.8700',
        fromRevision: 1,
        toRevision: 2,
        operator: '核对员',
        reason: '初测偏差更正',
        timestamp: 0,
      },
    ],
  },
]

const SEED_DRAFT_ID = 'ROUT-R14'

function seedDrafts(): RouteDraft[] {
  return [{ ...emptyDraft(SEED_DRAFT_ID, 'ROUT-R14'), values: { 行进日期: '2026-12-04' } }]
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readKey<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) {
    return clone(fallback)
  }
  const raw = window.localStorage.getItem(key)
  if (!raw) {
    window.localStorage.setItem(key, JSON.stringify(fallback))
    return clone(fallback)
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    window.localStorage.setItem(key, JSON.stringify(fallback))
    return clone(fallback)
  }
}

function writeKey<T>(key: string, value: T): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(key, JSON.stringify(value))
  }
}

// 内存缓存只服务当前标签页；跨标签页的权威来源始终是 localStorage + storage 事件。
let draftCache: RouteDraft[] | null = null
let pointCache: LocationPointMeta[] | null = null

export function loadDrafts(): RouteDraft[] {
  if (draftCache === null) {
    draftCache = readKey<RouteDraft[]>(DRAFT_STORAGE_KEY, seedDrafts())
  }
  return draftCache
}

export function saveDrafts(drafts: RouteDraft[]): void {
  draftCache = clone(drafts)
  writeKey(DRAFT_STORAGE_KEY, draftCache)
}

export function loadPoints(): LocationPointMeta[] {
  if (pointCache === null) {
    pointCache = readKey<LocationPointMeta[]>(POINT_STORAGE_KEY, SEED_POINTS)
  }
  return pointCache
}

export function savePoints(points: LocationPointMeta[]): void {
  pointCache = clone(points)
  writeKey(POINT_STORAGE_KEY, pointCache)
}

/** storage 事件（其它标签页写入）到达后丢弃缓存重读，保证拿到对方的最新落盘 */
export function invalidateCaches(changedKey?: string): void {
  if (!changedKey || changedKey === DRAFT_STORAGE_KEY) draftCache = null
  if (!changedKey || changedKey === POINT_STORAGE_KEY) pointCache = null
}

/** 测试与「清除本机数据」场景使用：全部缓存作废，下次读取重新播种 */
export function resetRouteDraftCaches(): void {
  draftCache = null
  pointCache = null
}

/** 写路径专用：绕过内存缓存直接读盘，避免在另一标签页刚落盘时基于旧缓存覆盖 */
export function readDraftsFresh(): RouteDraft[] {
  draftCache = null
  return loadDrafts()
}

export function readPointsFresh(): LocationPointMeta[] {
  pointCache = null
  return loadPoints()
}

export type StoreEvent =
  | { kind: 'drafts' }
  | { kind: 'points' }
  | { kind: 'form-drafts' }

type Listener = (event: StoreEvent) => void
const listeners = new Set<Listener>()

export function subscribeStore(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitStoreEvent(event: StoreEvent): void {
  for (const listener of listeners) listener(event)
}

export function bindStorageEvents(): () => void {
  if (typeof window === 'undefined') return () => undefined
  const handler = (event: StorageEvent) => {
    if (!event.key) return
    if (event.key === DRAFT_STORAGE_KEY) {
      invalidateCaches(DRAFT_STORAGE_KEY)
      emitStoreEvent({ kind: 'drafts' })
    } else if (event.key === POINT_STORAGE_KEY) {
      invalidateCaches(POINT_STORAGE_KEY)
      emitStoreEvent({ kind: 'points' })
    } else if (event.key === FORM_DRAFT_STORAGE_KEY) {
      emitStoreEvent({ kind: 'form-drafts' })
    }
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}

// ── 通用登记弹窗草稿：任何模块未提交的输入都按模块键独立留存 ──────────────

export function loadFormDrafts(): Record<string, Record<string, string>> {
  return readKey<Record<string, Record<string, string>>>(FORM_DRAFT_STORAGE_KEY, {})
}

export function saveFormDrafts(all: Record<string, Record<string, string>>): void {
  writeKey(FORM_DRAFT_STORAGE_KEY, all)
}

export function resetRouteDraftData(): void {
  draftCache = null
  pointCache = null
  saveDrafts(seedDrafts())
  savePoints(clone(SEED_POINTS))
}
