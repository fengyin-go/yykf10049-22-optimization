/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

// ── 路线续填草稿：坐标槽位与采样点位核对待办 ──────────────────────────────

/** 坐标槽位：一条路线只有起点、终点两处 */
export type CoordinateSlotKey = 'start' | 'end'

/** 坐标来源：凭采样点位确认，或经办手工录入 */
export type CoordinateSource = 'point' | 'manual'

/** 一套经经办确认的坐标快照 */
export type CoordinateRef = {
  coord: string
  source: CoordinateSource
  /** 来源点位编号；手工录入时为空串 */
  pointCode: string
  /** 确认时点位元数据的修订版本；手工录入为 0 */
  revision: number
}

/** 路线草稿里单个坐标槽位的完整状态 */
export type RouteSlotState = CoordinateRef & {
  /** 输入框原文：可能是点位编号（含历史点位号）或自由坐标文本 */
  input: string
  /** 最近一次落盘时间；0 表示本槽位还没填过 */
  updatedAt: number
  /** 本标签页正在编辑的原文，冲突处理后仍可找回续填 */
  localInput: string
  /** 该槽位曾确认过的坐标（含点位更正前的旧坐标），用于回查与一键换回 */
  history: CoordinateRef[]
}

/** 未交接完的坐标冲突：两套候选都保留，必须显式选定其一才能提交 */
export type CoordinateConflict = {
  slot: CoordinateSlotKey
  options: CoordinateRef[]
  /** 已选定候选的签名；null 表示尚未处理 */
  resolution: string | null
}

/** 路线续填草稿（复访草稿凭据） */
export type RouteDraft = {
  draftId: string
  routeCode: string
  start: RouteSlotState
  end: RouteSlotState
  /** 非坐标字段：行进日期、负责人、附注等 */
  values: Record<string, string>
  /** 最近一次与外部存储同步到的版本号 */
  baseRevision: number
  updatedAt: number
  conflicts: CoordinateConflict[]
  submitted: boolean
  submittedAt?: number
  createdEntryId?: number
}

/** 采样点位元数据：路线草稿凭据回查的权威来源 */
export type LocationPointMeta = {
  pointCode: string
  coord: string
  altitude: string
  status: string
  revision: number
  /** 兼容的历史点位号 */
  aliases: string[]
  note: string
  corrections: PointCorrection[]
}

/** 一次采样点位更正记录，连接路线草稿清单与点位核对待办 */
export type PointCorrection = {
  pointCode: string
  fromCoord: string
  correctedCoord: string
  fromRevision: number
  toRevision: number
  operator: string
  reason: string
  timestamp: number
}

/** 槽位输入解析结果 */
export type SlotResolution =
  | { kind: 'empty' }
  | { kind: 'expired'; point: LocationPointMeta }
  | { kind: 'resolved'; slot: RouteSlotState }
