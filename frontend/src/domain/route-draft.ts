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

export const ROUTE_DRAFT_MODULE = 'route'
export const SLOT_FIELDS: Record<CoordinateSlotKey, string> = {
  start: '起点坐标',
  end: '终点坐标',
}
export const SLOT_KEYS: CoordinateSlotKey[] = ['start', 'end']

/** 空槽位：经办还没填任何东西 */
export function emptySlot(): RouteSlotState {
  return {
    input: '',
    localInput: '',
    coord: '',
    source: 'manual',
    pointCode: '',
    revision: 0,
    updatedAt: 0,
    history: [],
  }
}

export function emptyDraft(draftId: string, routeCode = ''): RouteDraft {
  return {
    draftId,
    routeCode,
    start: emptySlot(),
    end: emptySlot(),
    values: {},
    baseRevision: 0,
    updatedAt: 0,
    conflicts: [],
    submitted: false,
  }
}

export function refSignature(ref: CoordinateRef): string {
  return `${ref.source}|${ref.pointCode}|${ref.revision}|${ref.coord}`
}

export function sameRef(a: CoordinateRef, b: CoordinateRef): boolean {
  return refSignature(a) === refSignature(b)
}

/** 只比较「实际确认的坐标」是否同一套，忽略点位修订号（更正后坐标文本不变时不算冲突） */
export function sameCoordinate(a: CoordinateRef, b: CoordinateRef): boolean {
  return a.coord === b.coord && a.source === b.source && a.pointCode === b.pointCode
}

/** 找点位：先按当前点位号，再按历史点位号兼容 */
export function findPoint(
  points: LocationPointMeta[],
  code: string,
): LocationPointMeta | undefined {
  const key = code.trim()
  if (!key) return undefined
  return points.find(
    (point) => point.pointCode === key || point.aliases.includes(key),
  )
}

/**
 * 解析槽位输入：
 * - 空输入 -> empty
 * - 命中点位编号（含历史号）且该编号已过期/点位已撤回 -> expired，可回原点位重选
 * - 命中点位 -> 用点位「当前」经纬度生成已确认坐标
 * - 其它文本 -> 经办手工录入
 */
export function resolveSlotInput(
  input: string,
  points: LocationPointMeta[],
  now: number,
): SlotResolution {
  const text = input.trim()
  if (!text) return { kind: 'empty' }
  const point = findPoint(points, text)
  if (point) {
    if (point.status === '已撤回' || point.aliases.includes(text)) {
      return { kind: 'expired', point }
    }
    return {
      kind: 'resolved',
      slot: {
        input: text,
        localInput: text,
        coord: point.coord,
        source: 'point',
        pointCode: point.pointCode,
        revision: point.revision,
        updatedAt: now,
        history: [],
      },
    }
  }
  return {
    kind: 'resolved',
    slot: {
      input: text,
      localInput: text,
      coord: text,
      source: 'manual',
      pointCode: '',
      revision: 0,
      updatedAt: now,
      history: [],
    },
  }
}

/** 经办在「过期输入」提示下回到原点位重选，拿到点位当前坐标 */
export function reselectPoint(
  point: LocationPointMeta,
  originalInput: string,
  now: number,
): RouteSlotState {
  return {
    input: point.pointCode,
    localInput: originalInput,
    coord: point.coord,
    source: 'point',
    pointCode: point.pointCode,
    revision: point.revision,
    updatedAt: now,
    history: [],
  }
}

function pushHistory(slot: RouteSlotState, ref: CoordinateRef): CoordinateRef[] {
  const rest = slot.history.filter((item) => !sameRef(item, ref))
  return [ref, ...rest].slice(0, 5)
}

/** 经办人在槽位上重新确认坐标（点位核对后回填），保留旧坐标来源可回查 */
export function confirmSlot(
  slot: RouteSlotState,
  next: RouteSlotState,
): RouteSlotState {
  if (!slot.coord || sameRef(slot, next)) {
    return { ...next, history: slot.history }
  }
  const previous: CoordinateRef = {
    coord: slot.coord,
    source: slot.source,
    pointCode: slot.pointCode,
    revision: slot.revision,
  }
  return { ...next, history: pushHistory(slot, previous) }
}

/**
 * 应用一次采样点位更正：
 * - 元数据版本抬升、追加更正记录
 * - 所有引用该点位（含历史号）的路线槽位同步到更正后的坐标，
 *   旧坐标进 history，来源仍标记为「点位确认」并带新修订号
 * - 引用该点位的未决冲突若候选坐标已全部失效，则交还经办人重新选定
 */
export function applyPointCorrection(
  draft: RouteDraft,
  correction: PointCorrection,
  nextPoint: LocationPointMeta,
): RouteDraft {
  const next: RouteDraft = {
    ...draft,
    start: { ...draft.start },
    end: { ...draft.end },
    conflicts: draft.conflicts.map((conflict) => ({ ...conflict })),
  }
  for (const key of SLOT_KEYS) {
    const slot = next[key]
    const references =
      slot.pointCode === correction.pointCode ||
      (slot.input.trim() && findPoint([nextPoint], slot.input)?.pointCode === correction.pointCode)
    if (!references || !slot.coord) continue
    const previous: CoordinateRef = {
      coord: slot.coord,
      source: slot.source,
      pointCode: slot.pointCode,
      revision: slot.revision,
    }
    // 已确认坐标回写路线续填待办：坐标来源保留为点位确认，修订号同步到更正后的版本
    next[key] = {
      ...slot,
      coord: correction.correctedCoord,
      source: 'point',
      pointCode: nextPoint.pointCode,
      revision: correction.toRevision,
      updatedAt: correction.timestamp,
      history: pushHistory(slot, previous),
    }
  }
  // 冲突候选里属于该点位的旧坐标同步刷新；刷新后两套候选若变成同一套，冲突自动消解
  for (const conflict of next.conflicts) {
    conflict.options = conflict.options.map((option) =>
      option.pointCode === correction.pointCode
        ? { ...option, coord: correction.correctedCoord, revision: correction.toRevision }
        : option,
    )
    const unique = dedupeOptions(conflict.options)
    if (unique.length === 1) {
      conflict.options = unique
      conflict.resolution = refSignature(unique[0])
    } else {
      conflict.options = unique
      if (conflict.resolution && !unique.some((o) => refSignature(o) === conflict.resolution)) {
        conflict.resolution = null
      }
    }
  }
  next.conflicts = next.conflicts.filter((conflict) => conflict.options.length > 1)
  return next
}

export function dedupeOptions(options: CoordinateRef[]): CoordinateRef[] {
  const seen = new Set<string>()
  const out: CoordinateRef[] = []
  for (const option of options) {
    const sig = refSignature(option)
    if (!seen.has(sig)) {
      seen.add(sig)
      out.push(option)
    }
  }
  return out
}

/**
 * 把另一标签页写入的同一条草稿合并进来。
 * 原则：本标签页已确认、但对方没有交接的坐标不能被静默覆盖；
 * 同一槽位两套不同坐标 -> 登记冲突，两边候选都保留；
 * 两个标签页分别改起点和终点 -> 字段级合并，互不丢失。
 */
export function mergeDraft(local: RouteDraft, remote: RouteDraft): RouteDraft {
  const merged: RouteDraft = {
    ...local,
    routeCode: remote.routeCode || local.routeCode,
    values: { ...local.values, ...remote.values },
    baseRevision: Math.max(local.baseRevision, remote.baseRevision),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    submitted: local.submitted || remote.submitted,
    submittedAt: local.submittedAt ?? remote.submittedAt,
    createdEntryId: local.createdEntryId ?? remote.createdEntryId,
    conflicts: local.conflicts.map((conflict) => ({ ...conflict })),
  }
  for (const key of SLOT_KEYS) {
    merged[key] = mergeSlot(local[key], remote[key], key, merged)
  }
  // 远端带来的冲突也要并进来（按槽位归一）
  for (const remoteConflict of remote.conflicts) {
    const existing = merged.conflicts.find((item) => item.slot === remoteConflict.slot)
    if (!existing) {
      merged.conflicts.push({ ...remoteConflict, options: [...remoteConflict.options] })
      continue
    }
    const options = dedupeOptions([...existing.options, ...remoteConflict.options])
    existing.options = options
    if (existing.resolution && !options.some((o) => refSignature(o) === existing.resolution)) {
      existing.resolution = null
    }
    if (options.length === 1) {
      existing.resolution = refSignature(options[0])
    }
  }
  merged.conflicts = merged.conflicts.filter((conflict) => conflict.options.length > 1)
  return merged
}

function mergeSlot(
  localSlot: RouteSlotState,
  remoteSlot: RouteSlotState,
  key: CoordinateSlotKey,
  draft: RouteDraft,
): RouteSlotState {
  // 本页输入文字始终保留，冲突处理后仍可续填原表
  const keepLocalInput = localSlot.localInput || remoteSlot.localInput
  const localFilled = Boolean(localSlot.coord)
  const remoteFilled = Boolean(remoteSlot.coord)

  if (!remoteFilled) {
    return { ...localSlot, localInput: keepLocalInput }
  }
  if (!localFilled) {
    // 本槽位本地空：接回对方已交接的坐标
    return { ...remoteSlot, localInput: keepLocalInput }
  }
  if (sameRef(localSlot, remoteSlot)) {
    // 完全同一套（含同一点位同一修订号），只同步文字与时间
    return {
      ...localSlot,
      input: remoteSlot.input || localSlot.input,
      localInput: keepLocalInput,
      updatedAt: Math.max(localSlot.updatedAt, remoteSlot.updatedAt),
    }
  }
  if (sameCoordinate(localSlot, remoteSlot)) {
    // 同一坐标的不同修订（点位更正传播）：接受新版本，旧版本进历史
    return confirmSlot(localSlot, { ...remoteSlot, localInput: keepLocalInput })
  }
  if (
    localSlot.source === 'point' &&
    remoteSlot.source === 'point' &&
    localSlot.pointCode &&
    localSlot.pointCode === remoteSlot.pointCode
  ) {
    // 同一点位的修订推进（更正后坐标也变了）：属于点位核对的更正传播，
    // 采用较新修订，经办原先确认的旧坐标进历史可回查，不登记为双方冲突。
    const newer = remoteSlot.revision >= localSlot.revision ? remoteSlot : localSlot
    return confirmSlot(localSlot, { ...newer, localInput: keepLocalInput })
  }
  // 真正分叉：两套不同坐标都保留为冲突候选；本地视图维持本页确认值，绝不静默覆盖
  const options = dedupeOptions([
    {
      coord: localSlot.coord,
      source: localSlot.source,
      pointCode: localSlot.pointCode,
      revision: localSlot.revision,
    },
    {
      coord: remoteSlot.coord,
      source: remoteSlot.source,
      pointCode: remoteSlot.pointCode,
      revision: remoteSlot.revision,
    },
  ])
  const existing = draft.conflicts.find((conflict) => conflict.slot === key)
  if (existing) {
    existing.options = dedupeOptions([...existing.options, ...options])
    if (existing.resolution && !existing.options.some((o) => refSignature(o) === existing.resolution)) {
      existing.resolution = null
    }
  } else {
    draft.conflicts.push({ slot: key, options, resolution: null })
  }
  return { ...localSlot, localInput: keepLocalInput }
}

/** 经办人显式选定冲突中的一套坐标；另一套不删除，留在 history 可回查 */
export function resolveConflict(
  draft: RouteDraft,
  slotKey: CoordinateSlotKey,
  signature: string,
  now: number,
): RouteDraft {
  const conflict = draft.conflicts.find((item) => item.slot === slotKey)
  if (!conflict) return draft
  const chosen = conflict.options.find((option) => refSignature(option) === signature)
  if (!chosen) return draft
  const slot = draft[slotKey]
  const previous: CoordinateRef = slot.coord
    ? { coord: slot.coord, source: slot.source, pointCode: slot.pointCode, revision: slot.revision }
    : chosen
  const history = slot.coord && !sameRef(slot, chosen) ? pushHistory(slot, previous) : slot.history
  const nextSlot: RouteSlotState = {
    ...slot,
    coord: chosen.coord,
    source: chosen.source,
    pointCode: chosen.pointCode,
    revision: chosen.revision,
    input: chosen.source === 'point' ? chosen.pointCode : chosen.coord,
    updatedAt: now,
    history,
  }
  const conflicts = draft.conflicts
    .map((item) =>
      item.slot === slotKey ? { ...item, resolution: signature } : item,
    )
    .filter((item) => item.options.length > 1)
  return { ...draft, [slotKey]: nextSlot, conflicts }
}

export type SubmitCheck = { ok: boolean; messages: string[] }

/** 提交前校验：必填齐全、坐标均经确认、无未处理冲突、点位引用未过期 */
export function checkSubmittable(
  draft: RouteDraft,
  points: LocationPointMeta[],
): SubmitCheck {
  const messages: string[] = []
  if (!draft.routeCode.trim()) messages.push('路线编号未填写')
  for (const key of SLOT_KEYS) {
    const slot = draft[key]
    const label = SLOT_FIELDS[key]
    if (!slot.coord.trim()) {
      messages.push(`${label}还没有经经办确认的坐标`)
      continue
    }
    const conflict = draft.conflicts.find((item) => item.slot === key)
    if (conflict && (!conflict.resolution || !conflict.options.some((o) => refSignature(o) === conflict.resolution))) {
      messages.push(`${label}存在两处不同坐标，需要先选定一套再提交`)
    }
    if (slot.source === 'point') {
      const point = findPoint(points, slot.pointCode)
      if (!point) {
        messages.push(`${label}引用的点位 ${slot.pointCode} 已不存在，请重新核对`)
      } else if (point.status === '已撤回') {
        messages.push(`${label}引用的点位 ${slot.pointCode} 已撤回，请回原点位重选`)
      } else if (point.revision !== slot.revision) {
        messages.push(`${label}引用的点位 ${slot.pointCode} 已更正，请确认采用更正后的坐标`)
      }
    }
  }
  return { ok: messages.length === 0, messages }
}

/** 从槽位历史或冲突候选里显式采用一套坐标（如点位更正后换回经办原先确认的旧坐标） */
export function applyChosenRef(
  draft: RouteDraft,
  slotKey: CoordinateSlotKey,
  chosen: CoordinateRef,
  now: number,
): RouteDraft {
  const slot = draft[slotKey]
  const previous: CoordinateRef = slot.coord
    ? { coord: slot.coord, source: slot.source, pointCode: slot.pointCode, revision: slot.revision }
    : chosen
  const history = slot.coord && !sameRef(slot, chosen) ? pushHistory(slot, previous) : slot.history
  const nextSlot: RouteSlotState = {
    ...slot,
    coord: chosen.coord,
    source: chosen.source,
    pointCode: chosen.pointCode,
    revision: chosen.revision,
    input: chosen.source === 'point' ? chosen.pointCode : chosen.coord,
    updatedAt: now,
    history,
  }
  // 该槽位若挂着冲突，选定后按同一签名落定（记录保留，便于回查另一套候选）
  const conflicts = draft.conflicts.map((item) =>
    item.slot === slotKey ? { ...item, resolution: refSignature(chosen) } : item,
  )
  return { ...draft, [slotKey]: nextSlot, conflicts }
}

/** 提交后草稿标记：保留凭据以便回查，不再出现在待续填清单 */
export function markSubmitted(draft: RouteDraft, entryId: number, now: number): RouteDraft {
  return {
    ...draft,
    submitted: true,
    submittedAt: now,
    createdEntryId: entryId,
    conflicts: draft.conflicts.filter((conflict) => {
      const resolved = conflict.resolution
      return !resolved || !conflict.options.some((o) => refSignature(o) === resolved)
    }),
  }
}

/** 路线已确认坐标的回查描述：从采样点位确认 X2 返回后，能查到 X2 的实际点位 */
export function describeProvenance(slot: RouteSlotState): string {
  if (!slot.coord) return '未填写'
  if (slot.source === 'point') {
    return `点位 ${slot.pointCode}（修订 r${slot.revision}）确认坐标：${slot.coord}`
  }
  return `经办手工录入坐标：${slot.coord}`
}
