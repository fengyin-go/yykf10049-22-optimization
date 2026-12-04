import { describe, expect, test } from 'node:test'
import assert from 'node:assert/strict'

import type { LocationPointMeta, RouteDraft, RouteSlotState } from '@/data/types'
import {
  applyChosenRef,
  applyPointCorrection,
  checkSubmittable,
  confirmSlot,
  describeProvenance,
  emptyDraft,
  emptySlot,
  findPoint,
  markSubmitted,
  mergeDraft,
  reselectPoint,
  resolveConflict,
  resolveSlotInput,
  sameCoordinate,
  sameRef,
} from '@/domain/route-draft'

const NOW = 1_700_000_000_000

function point(overrides: Partial<LocationPointMeta> = {}): LocationPointMeta {
  return {
    pointCode: 'X2',
    coord: '30.1800,120.0900',
    altitude: '57m',
    status: '待确认',
    revision: 1,
    aliases: [],
    note: '',
    corrections: [],
    ...overrides,
  }
}

function slot(overrides: Partial<RouteSlotState> = {}): RouteSlotState {
  return { ...emptySlot(), ...overrides }
}

function draftWith(start?: Partial<RouteSlotState>, end?: Partial<RouteSlotState>): RouteDraft {
  const draft = emptyDraft('ROUT-R14', 'ROUT-R14')
  if (start) draft.start = slot(start)
  if (end) draft.end = slot(end)
  return draft
}

describe('点位编号解析与历史兼容', () => {
  const points: LocationPointMeta[] = [
    point(),
    point({ pointCode: 'X3', coord: '30.21,120.15', status: '草稿', aliases: ['LOCA-OLD-03'] }),
    point({ pointCode: 'X9', coord: '29.98,119.87', status: '已撤回', revision: 2, aliases: ['X9-OLD'] }),
  ]

  test('当前点位号解析为带点位来源的已确认坐标', () => {
    const result = resolveSlotInput('X2', points, NOW)
    assert.equal(result.kind, 'resolved')
    if (result.kind !== 'resolved') return
    assert.equal(result.slot.coord, '30.1800,120.0900')
    assert.equal(result.slot.source, 'point')
    assert.equal(result.slot.pointCode, 'X2')
    assert.equal(result.slot.revision, 1)
  })

  test('历史点位号仍可识别，并提示输入已过期', () => {
    const result = resolveSlotInput('LOCA-OLD-03', points, NOW)
    assert.equal(result.kind, 'expired')
    if (result.kind !== 'expired') return
    assert.equal(result.point.pointCode, 'X3')
  })

  test('已撤回点位的历史输入判定为过期，可回原点位重选', () => {
    const result = resolveSlotInput('X9-OLD', points, NOW)
    assert.equal(result.kind, 'expired')
    const reselected = reselectPoint(points[2], 'X9-OLD', NOW)
    assert.equal(reselected.coord, '29.98,119.87')
    assert.equal(reselected.pointCode, 'X9')
    assert.equal(reselected.localInput, 'X9-OLD')
  })

  test('非点位文本按经办手工录入处理', () => {
    const result = resolveSlotInput('30.10,120.00', points, NOW)
    assert.equal(result.kind, 'resolved')
    if (result.kind !== 'resolved') return
    assert.equal(result.slot.source, 'manual')
    assert.equal(result.slot.coord, '30.10,120.00')
  })

  test('findPoint 同时识别当前号与历史号', () => {
    assert.equal(findPoint(points, 'X3')?.pointCode, 'X3')
    assert.equal(findPoint(points, 'LOCA-OLD-03')?.pointCode, 'X3')
    assert.equal(findPoint(points, 'NONE'), undefined)
  })
})

describe('坐标确认与来源保留', () => {
  test('重新确认坐标时，旧坐标进入历史且来源完整保留', () => {
    const previous = slot({
      coord: '30.18,120.09',
      source: 'point',
      pointCode: 'X2',
      revision: 1,
      input: 'X2',
    })
    const next = slot({
      coord: '30.20,120.10',
      source: 'point',
      pointCode: 'X2',
      revision: 2,
      input: 'X2',
    })
    const merged = confirmSlot(previous, next)
    assert.equal(merged.coord, '30.20,120.10')
    assert.equal(merged.revision, 2)
    assert.equal(merged.history.length, 1)
    assert.equal(merged.history[0].coord, '30.18,120.09')
    assert.equal(merged.history[0].source, 'point')
  })

  test('点位更正后坐标来源描述仍可回查实际点位', () => {
    const text = describeProvenance(
      slot({ coord: '30.20,120.10', source: 'point', pointCode: 'X2', revision: 2 }),
    )
    assert.match(text, /X2/)
    assert.match(text, /r2/)
    assert.match(text, /30\.20,120\.10/)
  })
})

describe('采样点位更正同步路线草稿', () => {
  const points: LocationPointMeta[] = [
    point({ pointCode: 'X2', coord: '30.18,120.09', status: '待确认', revision: 1 }),
    point({ pointCode: 'X1', coord: '30.10,120.01', status: '已确认', revision: 1 }),
  ]
  const correction = {
    pointCode: 'X2',
    fromCoord: '30.18,120.09',
    correctedCoord: '30.22,120.22',
    fromRevision: 1,
    toRevision: 2,
    operator: '经办人',
    reason: '现场复核更正',
    timestamp: NOW + 10,
  }
  const nextPoint = point({ pointCode: 'X2', coord: '30.22,120.22', status: '已确认', revision: 2 })

  test('更正结果回写引用该点位的槽位，来源仍为点位确认', () => {
    const draft = draftWith(
      { coord: '30.10,120.01', source: 'point', pointCode: 'X1', revision: 1, input: 'X1' },
      { coord: '30.18,120.09', source: 'point', pointCode: 'X2', revision: 1, input: 'X2' },
    )
    const updated = applyPointCorrection(draft, correction, nextPoint)
    assert.equal(updated.start.coord, '30.10,120.01')
    assert.equal(updated.end.coord, '30.22,120.22')
    assert.equal(updated.end.source, 'point')
    assert.equal(updated.end.revision, 2)
    assert.equal(updated.end.history[0].coord, '30.18,120.09')
  })

  test('另一页更正同一点位后，本页经 storage 同步拿到更正版，合并不产生冲突', () => {
    const local = draftWith(undefined, {
      coord: '30.18,120.09',
      source: 'point',
      pointCode: 'X2',
      revision: 1,
      input: 'X2',
    })
    // 另一标签页落盘的版本：点位更正已经通过 applyPointCorrection 传播进草稿
    const remote = applyPointCorrection(local, correction, nextPoint)
    // 本标签页收到 storage 事件后与远端合并
    const merged = mergeDraft(local, remote)
    assert.equal(merged.conflicts.length, 0)
    assert.equal(merged.end.coord, '30.22,120.22')
    assert.equal(merged.end.revision, 2)
  })

  test('未引用更正点位的槽位保持不变', () => {
    const draft = draftWith({ coord: 'A', source: 'manual', input: 'A' })
    const updated = applyPointCorrection(draft, correction, nextPoint)
    assert.equal(updated.start.coord, 'A')
    assert.deepEqual(updated.start.history, [])
  })
})

describe('两个窗口对同一草稿的字段级合并', () => {
  test('分别改起点和终点，返回合并后两项输入都保留', () => {
    const base = draftWith()
    const windowA: RouteDraft = {
      ...base,
      start: slot({ coord: 'A1', source: 'manual', input: 'A1', localInput: 'A1', updatedAt: 1 }),
    }
    const windowB: RouteDraft = {
      ...base,
      end: slot({ coord: 'B2', source: 'manual', input: 'B2', localInput: 'B2', updatedAt: 2 }),
    }
    const merged = mergeDraft(windowA, windowB)
    assert.equal(merged.start.coord, 'A1')
    assert.equal(merged.end.coord, 'B2')
    assert.equal(merged.conflicts.length, 0)
  })

  test('同一槽位两套不同坐标登记冲突，本页坐标不被静默覆盖', () => {
    const local = draftWith(slot({ coord: 'A1', source: 'manual', input: 'A1', localInput: 'A1' }))
    const remote = draftWith(slot({ coord: 'A2', source: 'manual', input: 'A2', localInput: 'A2' }))
    const merged = mergeDraft(local, remote)
    assert.equal(merged.start.coord, 'A1', '当前标签页确认值必须保留')
    assert.equal(merged.start.localInput, 'A1')
    assert.equal(merged.conflicts.length, 1)
    assert.equal(merged.conflicts[0].slot, 'start')
    const coords = merged.conflicts[0].options.map((option) => option.coord).sort()
    assert.deepEqual(coords, ['A1', 'A2'])
    assert.equal(merged.conflicts[0].resolution, null)
  })

  test('同一槽位相同坐标（修订号不同）走更正合并而非冲突', () => {
    const local = draftWith(slot({ coord: 'SAME', source: 'point', pointCode: 'X2', revision: 1 }))
    const remote = draftWith(slot({ coord: 'SAME', source: 'point', pointCode: 'X2', revision: 2 }))
    assert.ok(sameCoordinate(local.start, remote.start))
    assert.ok(!sameRef(local.start, remote.start))
    const merged = mergeDraft(local, remote)
    assert.equal(merged.conflicts.length, 0)
    assert.equal(merged.start.revision, 2)
  })

  test('冲突显式选定后只保留一套当前坐标，另一套留在历史可回查', () => {
    const local = draftWith(slot({ coord: 'A1', source: 'manual', input: 'A1', localInput: 'A1' }))
    const remote = draftWith(slot({ coord: 'A2', source: 'manual', input: 'A2', localInput: 'A2' }))
    let merged = mergeDraft(local, remote)
    const optionA2 = merged.conflicts[0].options.find((option) => option.coord === 'A2')!
    merged = resolveConflict(merged, 'start', `${optionA2.source}|${optionA2.pointCode}|${optionA2.revision}|${optionA2.coord}`, NOW)
    assert.equal(merged.start.coord, 'A2')
    assert.equal(merged.start.history[0].coord, 'A1')
    const conflict = merged.conflicts.find((item) => item.slot === 'start')
    assert.ok(conflict?.resolution)
  })

  test('applyChosenRef 可换回历史坐标并同步落定冲突', () => {
    let draft = mergeDraft(
      draftWith(slot({ coord: 'A1', source: 'manual', input: 'A1' })),
      draftWith(slot({ coord: 'A2', source: 'manual', input: 'A2' })),
    )
    const a1 = draft.conflicts[0].options.find((option) => option.coord === 'A1')!
    draft = applyChosenRef(draft, 'start', a1, NOW)
    assert.equal(draft.start.coord, 'A1')
    assert.ok(draft.conflicts[0].resolution)
  })

  test('一方清空槽位不会抹掉另一方已确认的坐标', () => {
    const local = draftWith(slot({ coord: 'A1', source: 'manual', input: 'A1' }))
    const remote = draftWith() // 另一窗口该槽位为空
    const merged = mergeDraft(local, remote)
    assert.equal(merged.start.coord, 'A1')
    assert.equal(merged.conflicts.length, 0)
  })
})

describe('提交校验与草稿生命周期', () => {
  const points: LocationPointMeta[] = [
    point({ pointCode: 'X2', coord: '30.22,120.22', status: '已确认', revision: 2 }),
  ]

  test('未确认坐标、未决冲突、点位过期都会阻止提交', () => {
    const incomplete = draftWith()
    assert.equal(checkSubmittable(incomplete, points).ok, false)

    let conflicted = mergeDraft(
      draftWith(slot({ coord: 'A1', source: 'manual' }), slot({ coord: 'B', source: 'manual' })),
      draftWith(slot({ coord: 'A2', source: 'manual' })),
    )
    const check = checkSubmittable(conflicted, points)
    assert.ok(check.messages.some((message) => message.includes('选定一套')))

    const stale = draftWith(
      slot({ coord: 'OLD', source: 'point', pointCode: 'X2', revision: 1 }),
      slot({ coord: 'B', source: 'manual' }),
    )
    const staleCheck = checkSubmittable(stale, points)
    assert.ok(staleCheck.messages.some((message) => message.includes('已更正')))
  })

  test('冲突处理后仍可续填并通过校验提交', () => {
    let draft = mergeDraft(
      draftWith(slot({ coord: 'A1', source: 'manual' }), slot({ coord: 'B2', source: 'manual' })),
      draftWith(slot({ coord: 'A2', source: 'manual' })),
    )
    const chosen = draft.conflicts[0].options[0]
    draft = resolveConflict(
      draft,
      'start',
      `${chosen.source}|${chosen.pointCode}|${chosen.revision}|${chosen.coord}`,
      NOW,
    )
    const check = checkSubmittable(draft, points)
    assert.deepEqual(check.messages.filter((m) => m.includes('选定一套')), [])
  })

  test('点位来源槽位引用当前修订时校验通过', () => {
    const draft = draftWith(
      slot({ coord: '30.22,120.22', source: 'point', pointCode: 'X2', revision: 2 }),
      slot({ coord: 'B2', source: 'manual' }),
    )
    const check = checkSubmittable(draft, points)
    assert.ok(check.messages.every((message) => !message.includes('X2')))
  })

  test('markSubmitted 保留凭据，草稿从待续填清单语义上退出', () => {
    const draft = draftWith()
    const submitted = markSubmitted(draft, 42, NOW)
    assert.equal(submitted.submitted, true)
    assert.equal(submitted.createdEntryId, 42)
    assert.ok(submitted.submittedAt)
  })
})

describe('R14 场景端到端（纯领域层）', () => {
  test('填起点和半个终点 → 离开再打开，两项原样保留', () => {
    let draft = draftWith()
    const startResolution = resolveSlotInput('X1', [point({ pointCode: 'X1', coord: 'S1' })], NOW)
    assert.equal(startResolution.kind, 'resolved')
    if (startResolution.kind === 'resolved') {
      draft = { ...draft, start: confirmSlot(draft.start, startResolution.slot) }
    }
    const endResolution = resolveSlotInput('X2', [point({ pointCode: 'X2', coord: 'HALF' })], NOW)
    if (endResolution.kind === 'resolved') {
      draft = { ...draft, end: confirmSlot(draft.end, endResolution.slot) }
    }
    // 序列化/反序列化模拟刷新
    const reopened: RouteDraft = JSON.parse(JSON.stringify(draft))
    assert.equal(reopened.start.coord, 'S1')
    assert.equal(reopened.start.pointCode, 'X1')
    assert.equal(reopened.end.coord, 'HALF')
    assert.equal(reopened.end.pointCode, 'X2')
  })
})
