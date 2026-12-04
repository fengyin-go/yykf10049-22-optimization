import type { ActionResult } from '@/data/types'
import type {
  CoordinateConflict,
  CoordinateRef,
  CoordinateSlotKey,
  LocationPointMeta,
  PointCorrection,
  RouteDraft,
  RouteSlotState,
  SlotResolution,
} from '@/data/types'
import {
  bindStorageEvents,
  emitStoreEvent,
  loadDrafts,
  loadFormDrafts,
  loadPoints,
  readDraftsFresh,
  readPointsFresh,
  saveDrafts,
  saveFormDrafts,
  savePoints,
  subscribeStore,
} from '@/data/route-draft-store'
import {
  SLOT_KEYS,
  applyChosenRef,
  applyPointCorrection,
  checkSubmittable,
  confirmSlot,
  describeProvenance,
  emptyDraft,
  findPoint,
  markSubmitted,
  reselectPoint,
  refSignature,
  resolveConflict as resolveConflictDomain,
  resolveSlotInput,
} from '@/domain/route-draft'
import { createEntry } from '@/api/local-service'

// 本标签页自己最后一次写入各槽位的坐标签名。
// 读盘时：磁盘值等于本页末次写入 -> 没有外部改动，基线就是它；
// 磁盘值不同 -> 另一标签页改过且没交接，基线保留本页末次写入，从而触发冲突而非静默覆盖。
const lastWritten = new Map<string, string>()
// 本标签页最后一次已知的完整草稿快照：远端改了某个槽位后，仍能还原本页视角的另一侧坐标
const lastKnownDraft = new Map<string, RouteDraft>()

function observeKey(draftId: string, slotKey: CoordinateSlotKey): string {
  return `${draftId}::${slotKey}`
}

function currentSignature(draft: RouteDraft, slotKey: CoordinateSlotKey): string {
  const slot = draft[slotKey]
  return refSignature({ coord: slot.coord, source: slot.source, pointCode: slot.pointCode, revision: slot.revision })
}

/** 读盘后维护本页基线：只在没有本页写记录时把磁盘值当作初始基线 */
function syncObserved(drafts: RouteDraft[]): void {
  for (const draft of drafts) {
    for (const key of SLOT_KEYS) {
      const token = observeKey(draft.draftId, key)
      if (!lastWritten.has(token)) lastWritten.set(token, currentSignature(draft, key))
    }
    if (!lastKnownDraft.has(draft.draftId)) {
      lastKnownDraft.set(draft.draftId, JSON.parse(JSON.stringify(draft)) as RouteDraft)
    }
  }
}

/** 测试或重置场景使用：清空本标签页的写记录 */
export function resetDraftSession(): void {
  lastWritten.clear()
  lastKnownDraft.clear()
}

function isPointCorrection(
  storedSlot: RouteSlotState,
  observedSlotSig: string,
): boolean {
  // 基线里也是同一点位来源、点位号一致，只是修订号推进 -> 点位更正传播，按新坐标收敛
  if (storedSlot.source !== 'point' || !storedSlot.pointCode) return false
  const [source, pointCode] = observedSlotSig.split('|')
  return source === 'point' && pointCode === storedSlot.pointCode
}

let bound = false
/** 应用启动时调用一次：两个标签页同时操作同一草稿时，靠 storage 事件收敛 */
export function initRouteDraftSync(): void {
  if (bound) return
  bound = true
  bindStorageEvents()
}

export function onDraftStoreChange(listener: () => void): () => void {
  return subscribeStore((event) => {
    if (event.kind === 'drafts' || event.kind === 'points') listener()
  })
}

// ── 路线草稿清单 ──────────────────────────────────────────────────────────

export function listRouteDrafts(includeSubmitted = false): RouteDraft[] {
  const drafts = loadDrafts()
  // 每次读盘都把观察基线对齐到当前磁盘，storage 事件后另一标签页的改动可被识别
  syncObserved(drafts)
  return includeSubmitted ? drafts : drafts.filter((draft) => !draft.submitted)
}

export function getRouteDraft(draftId: string): RouteDraft | undefined {
  const draft = loadDrafts().find((item) => item.draftId === draftId)
  if (draft) syncObserved([draft])
  return draft
}

export function createRouteDraft(routeCode: string): RouteDraft {
  const drafts = readDraftsFresh()
  const id = `ROUT-${String(Date.now()).slice(-6)}`
  const draft = emptyDraft(id, routeCode.trim())
  saveDrafts([...drafts, draft])
  syncObserved([draft])
  emitStoreEvent({ kind: 'drafts' })
  return draft
}

function persistDraft(next: RouteDraft): void {
  // 落盘前再读一次盘：同一标签页里两个面板的连续操作也不会互相覆盖
  const drafts = readDraftsFresh().map((draft) =>
    draft.draftId === next.draftId ? next : draft,
  )
  if (!drafts.some((draft) => draft.draftId === next.draftId)) drafts.push(next)
  saveDrafts(drafts)
  // 记录本标签页末次写入，作为下一次三路合并的本页基线
  for (const key of SLOT_KEYS) {
    lastWritten.set(observeKey(next.draftId, key), currentSignature(next, key))
  }
  lastKnownDraft.set(next.draftId, JSON.parse(JSON.stringify(next)) as RouteDraft)
  emitStoreEvent({ kind: 'drafts' })
}

/**
 * 保存一个槽位的输入（三路合并：本页基线 / 磁盘最新 / 本页新值）。
 * - 只有一方改动的槽位直接采用，不丢输入；
 * - 双方都改了同一槽位且不是点位更正传播时，登记冲突、两套候选都保留，绝不静默覆盖。
 */
export function saveSlotInput(
  draftId: string,
  slotKey: CoordinateSlotKey,
  input: string,
): { draft: RouteDraft; resolution: SlotResolution } {
  const points = readPointsFresh()
  const drafts = readDraftsFresh()
  const stored = drafts.find((draft) => draft.draftId === draftId)
  if (!stored) {
    persistDraft(emptyDraft(draftId))
    return saveSlotInput(draftId, slotKey, input)
  }

  // 本页编辑前的视图取自本页最后已知快照（远端可能已改写磁盘，不能拿磁盘当本页视角）
  const known = lastKnownDraft.get(draftId) ?? stored
  // 早期 return 后 stored 必存在；固定别名供闭包内使用，避免类型收窄失效
  const disk: RouteDraft = stored
  const baselineDraft: RouteDraft = JSON.parse(JSON.stringify(known)) as RouteDraft
  // 深拷贝工作副本，只在被编辑槽位上落本页新值；其余槽位先还本页已知值
  const next: RouteDraft = JSON.parse(JSON.stringify(known)) as RouteDraft
  const resolution = resolveSlotInput(input, points, Date.now())
  if (resolution.kind === 'resolved') {
    next[slotKey] = confirmSlot(known[slotKey], resolution.slot)
  } else {
    next[slotKey] = { ...next[slotKey], localInput: input, input }
  }
  next.updatedAt = Date.now()
  next.baseRevision = stored.baseRevision + 1
  // 先快照本页各槽位确认值，避免后续合并改写后丢失本地候选
  const localRefs = new Map<CoordinateSlotKey, CoordinateRef>()
  for (const key of SLOT_KEYS) {
    const slot = next[key]
    localRefs.set(key, { coord: slot.coord, source: slot.source, pointCode: slot.pointCode, revision: slot.revision })
  }

  for (const key of SLOT_KEYS) {
    const token = observeKey(draftId, key)
    const baselineSig = lastWritten.get(token) ?? currentSignature(baselineDraft, key)
    const storedSig = currentSignature(disk, key)
    const localRef = localRefs.get(key)!
    const localSig = refSignature(localRef)
    const remoteChanged = storedSig !== baselineSig
    const editedByMe = key === slotKey

    if (!remoteChanged) continue // 磁盘没动：本页值（改或没改）原样保留
    if (!editedByMe) {
      // 本页没编辑这个槽位，但远端改了：本页仍持有自己确认过的旧值 -> 双方分叉
      if (!disk[key].coord || !localRef.coord) {
        next[key] = localRef.coord ? { ...next[key] } : { ...disk[key] }
        continue
      }
      if (isPointCorrection(disk[key], baselineSig)) {
        next[key] = confirmSlot(disk[key], {
          ...next[key],
          coord: disk[key].coord,
          source: 'point',
          pointCode: disk[key].pointCode,
          revision: disk[key].revision,
        })
        continue
      }
      registerConflict()
      continue
    }
    // 本页正在编辑该槽位：对比本页新值与远端值
    if (localSig === storedSig) continue // 双方写成了同一套，无需处理
    if (!disk[key].coord || !localRef.coord) {
      next[key] = localRef.coord
        ? { ...next[key], coord: localRef.coord, source: localRef.source, pointCode: localRef.pointCode, revision: localRef.revision }
        : { ...disk[key] }
      continue
    }
    if (isPointCorrection(disk[key], baselineSig)) {
      // 点位更正传播：采用更正后坐标，本页旧值进历史可回查，不判冲突
      next[key] = confirmSlot(disk[key], {
        ...next[key],
        coord: disk[key].coord,
        source: 'point',
        pointCode: disk[key].pointCode,
        revision: disk[key].revision,
      })
      continue
    }
    registerConflict()

    function registerConflict() {
      // 两套候选都保留，当前维持本页确认值
      const options = [
        localRef,
        { coord: disk[key].coord, source: disk[key].source, pointCode: disk[key].pointCode, revision: disk[key].revision },
      ]
      next[key] = { ...next[key], coord: localRef.coord, source: localRef.source, pointCode: localRef.pointCode, revision: localRef.revision }
      const existing = next.conflicts.find((item) => item.slot === key)
      const deduped = (existing ? [...existing.options, ...options] : options).filter(
        (option, index, all) => all.findIndex((o) => refSignature(o) === refSignature(option)) === index,
      )
      if (existing) {
        existing.options = deduped
        if (existing.resolution && !deduped.some((o) => refSignature(o) === existing.resolution)) {
          existing.resolution = null
        }
      } else {
        next.conflicts.push({ slot: key, options: deduped, resolution: null })
      }
    }
  }

  persistDraft(next)
  return { draft: next, resolution }
}

/** 保存非坐标字段（行进日期、负责人、附注等），不触碰坐标槽位 */
export function saveDraftValue(draftId: string, field: string, value: string): RouteDraft {
  const drafts = readDraftsFresh()
  const stored = drafts.find((draft) => draft.draftId === draftId) ?? emptyDraft(draftId)
  const next: RouteDraft = {
    ...stored,
    values: { ...stored.values, [field]: value },
    updatedAt: Date.now(),
    baseRevision: stored.baseRevision + 1,
  }
  persistDraft(next)
  return next
}

/** 保存路线编号（草稿顶层字段），不触碰坐标槽位 */
export function saveRouteCode(draftId: string, routeCode: string): RouteDraft {
  const drafts = readDraftsFresh()
  const stored = drafts.find((draft) => draft.draftId === draftId) ?? emptyDraft(draftId)
  const next: RouteDraft = {
    ...stored,
    routeCode: routeCode.trim(),
    updatedAt: Date.now(),
    baseRevision: stored.baseRevision + 1,
  }
  persistDraft(next)
  return next
}

/** 过期输入：回原点位按当前坐标重选 */
export function reselectExpiredPoint(
  draftId: string,
  slotKey: CoordinateSlotKey,
  pointCode: string,
): ActionResult {
  const point = findPoint(loadPoints(), pointCode)
  if (!point) return { ok: false, message: `没有找到点位 ${pointCode}` }
  const draft = getRouteDraft(draftId)
  if (!draft) return { ok: false, message: '路线草稿已不存在' }
  const slot = draft[slotKey]
  const nextSlot = reselectPoint(point, slot.localInput || slot.input, Date.now())
  persistDraft({ ...draft, [slotKey]: confirmSlot(slot, nextSlot), updatedAt: Date.now() })
  return { ok: true, message: `已回到点位 ${point.pointCode}，采用当前坐标 ${point.coord}` }
}

/** 采用历史/候选坐标（点位更正后保留经办实际确认的坐标来源，可一键换回） */
export function adoptSlotRef(
  draftId: string,
  slotKey: CoordinateSlotKey,
  ref: CoordinateRef,
): ActionResult {
  const draft = getRouteDraft(draftId)
  if (!draft) return { ok: false, message: '路线草稿已不存在' }
  persistDraft(applyChosenRef(draft, slotKey, ref, Date.now()))
  return { ok: true, message: '已采用选定的坐标' }
}

/** 显式处理坐标冲突：只允许保存一套经经办确认的坐标，另一套留在候选与历史里 */
export function settleConflict(
  draftId: string,
  slotKey: CoordinateSlotKey,
  signature: string,
): ActionResult {
  const draft = getRouteDraft(draftId)
  if (!draft) return { ok: false, message: '路线草稿已不存在' }
  const next = resolveConflictDomain(draft, slotKey, signature, Date.now())
  if (next === draft) return { ok: false, message: '该候选坐标已失效，请重新核对' }
  persistDraft(next)
  return { ok: true, message: '冲突已处理，已保留经办选定的坐标' }
}

export function draftConflicts(draft: RouteDraft): CoordinateConflict[] {
  return draft.conflicts
}

export function slotProvenance(slot: RouteSlotState): string {
  return describeProvenance(slot)
}

// ── 采样点位核对待办 ──────────────────────────────────────────────────────

export function listPoints(): LocationPointMeta[] {
  return loadPoints()
}

export type PointTodo = {
  point: LocationPointMeta
  referencedBy: string[]
  pending: boolean
}

/** 点位核对待办：被未提交路线草稿引用、或点位本身未确认的，都要核对 */
export function listPointTodos(): PointTodo[] {
  const drafts = listRouteDrafts()
  return loadPoints().map((point) => {
    const referencedBy = drafts
      .filter((draft) =>
        SLOT_KEYS.some((key) => {
          const slot = draft[key]
          return slot.pointCode === point.pointCode || point.aliases.includes(slot.input.trim())
        }),
      )
      .map((draft) => draft.draftId)
    return {
      point,
      referencedBy,
      pending: point.status !== '已确认' || referencedBy.length > 0,
    }
  })
}

/**
 * 点位更正（在采样点位页确认）：
 * 1. 点位元数据抬修订号、追加更正记录；
 * 2. 所有引用该点位的路线草稿同步更正结果，实际选定的坐标回写路线续填待办；
 * 3. 坐标来源仍为「点位确认」，旧坐标进入槽位历史可回查。
 */
export function correctPoint(input: {
  pointCode: string
  correctedCoord: string
  altitude?: string
  operator: string
  reason: string
}): ActionResult {
  const points = readPointsFresh()
  const index = points.findIndex((point) => point.pointCode === input.pointCode)
  if (index < 0) return { ok: false, message: `没有找到点位 ${input.pointCode}` }
  const point = points[index]
  const now = Date.now()
  const correction: PointCorrection = {
    pointCode: point.pointCode,
    fromCoord: point.coord,
    correctedCoord: input.correctedCoord.trim(),
    fromRevision: point.revision,
    toRevision: point.revision + 1,
    operator: input.operator.trim() || '经办人',
    reason: input.reason.trim() || '点位坐标核对更正',
    timestamp: now,
  }
  const nextPoint: LocationPointMeta = {
    ...point,
    coord: correction.correctedCoord,
    altitude: input.altitude?.trim() || point.altitude,
    status: '已确认',
    revision: correction.toRevision,
    note: input.reason.trim() || point.note,
    corrections: [...point.corrections, correction],
  }
  savePoints(points.map((item) => (item.pointCode === point.pointCode ? nextPoint : item)))
  emitStoreEvent({ kind: 'points' })

  const drafts = readDraftsFresh().map((draft) => applyPointCorrection(draft, correction, nextPoint))
  saveDrafts(drafts)
  // 点位更正是本标签页自己的操作，同步本页基线，避免后续被误判成外部未交接改动
  syncObserved(drafts)
  for (const draft of drafts) {
    for (const key of SLOT_KEYS) {
      lastWritten.set(observeKey(draft.draftId, key), currentSignature(draft, key))
    }
    lastKnownDraft.set(draft.draftId, JSON.parse(JSON.stringify(draft)) as RouteDraft)
  }
  emitStoreEvent({ kind: 'drafts' })
  return {
    ok: true,
    message: `点位 ${point.pointCode} 已更正（r${correction.toRevision}），引用该点位的路线草稿已同步`,
  }
}

// ── 提交：同一草稿两处同时提交时，不能静默覆盖另一方未交接的坐标 ──────────

export function submitRouteDraft(draftId: string): ActionResult & { entryId?: number } {
  const drafts = readDraftsFresh()
  const draft = drafts.find((item) => item.draftId === draftId)
  if (!draft) return { ok: false, message: '路线草稿已不存在' }
  if (draft.submitted) {
    return { ok: false, message: '该草稿已经提交，可在已提交清单中回查' }
  }
  const check = checkSubmittable(draft, readPointsFresh())
  if (!check.ok) {
    return { ok: false, message: check.messages.join('；') }
  }
  const values = {
    路线编号: draft.routeCode,
    起点坐标: draft.start.coord,
    终点坐标: draft.end.coord,
    行进日期: draft.values['行进日期'] ?? '',
    负责人: draft.values['负责人'] ?? '',
    附注: draft.values['附注'] ?? '',
  }
  // 只保存一套经经办确认的坐标，并把坐标来源随路线登记一起落盘，供回查实际点位
  const extra = {
    起点坐标来源: describeProvenance(draft.start),
    终点坐标来源: describeProvenance(draft.end),
    复访草稿凭据: draft.draftId,
  }
  const result = createEntry('route', values, extra)
  if (!result.ok || result.entryId === undefined) return result
  // 重新读盘再标记，避免把另一标签页刚写入的槽位更新覆盖掉
  const latest = readDraftsFresh().find((item) => item.draftId === draftId) ?? draft
  persistDraft(markSubmitted(latest, result.entryId, Date.now()))
  return { ok: true, message: `路线 ${draft.routeCode} 已登记，坐标来源已留存可回查`, entryId: result.entryId }
}

// ── 通用登记弹窗草稿（切换页面/刷新恢复未提交输入） ───────────────────────

export function getFormDraft(moduleKey: string): Record<string, string> {
  return loadFormDrafts()[moduleKey] ?? {}
}

export function saveFormDraft(moduleKey: string, values: Record<string, string>): void {
  const all = loadFormDrafts()
  const hasInput = Object.values(values).some((value) => value.trim() !== '')
  const next = { ...all }
  if (hasInput) {
    next[moduleKey] = { ...values }
  } else {
    delete next[moduleKey]
  }
  saveFormDrafts(next)
  emitStoreEvent({ kind: 'form-drafts' })
}

export function clearFormDraft(moduleKey: string): void {
  const all = loadFormDrafts()
  delete all[moduleKey]
  saveFormDrafts(all)
  emitStoreEvent({ kind: 'form-drafts' })
}

export function onFormDraftChange(listener: () => void): () => void {
  return subscribeStore((event) => {
    if (event.kind === 'form-drafts') listener()
  })
}
