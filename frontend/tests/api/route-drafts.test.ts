import { describe, test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  DRAFT_STORAGE_KEY,
  resetRouteDraftCaches,
} from '@/data/route-draft-store'
import { invalidateEntryCache, listRows, resetRows } from '@/data/local-store'
import {
  adoptSlotRef,
  correctPoint,
  getFormDraft,
  saveFormDraft,
  clearFormDraft,
  listPointTodos,
  listRouteDrafts,
  reselectExpiredPoint,
  resetDraftSession,
  saveDraftValue,
  saveRouteCode,
  saveSlotInput,
  settleConflict,
  submitRouteDraft,
} from '@/api/route-drafts'

// ── 浏览器环境最小桩件：localStorage + window ─────────────────────────────
class MemoryStorage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value))
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  clear() {
    this.map.clear()
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
}

const storage = new MemoryStorage()
;(globalThis as Record<string, unknown>).localStorage = storage
;(globalThis as Record<string, unknown>).window = globalThis

beforeEach(() => {
  storage.clear()
  invalidateEntryCache()
  resetRouteDraftCaches()
  resetDraftSession()
  resetRows('route')
  resetRows('location')
})

const DRAFT_ID = 'ROUT-R14'

describe('路线草稿持久化与复访凭据', () => {
  test('填完 R14 起点和半个终点，离开再打开（重读存储）两项原样保留', () => {
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    saveSlotInput(DRAFT_ID, 'end', 'X2')
    const reopened = listRouteDrafts(true).find((draft) => draft.draftId === DRAFT_ID)!
    assert.equal(reopened.start.pointCode, 'X1')
    assert.ok(reopened.start.coord.length > 0)
    assert.equal(reopened.start.source, 'point')
    assert.equal(reopened.end.pointCode, 'X2')
    assert.ok(reopened.end.coord.length > 0)
    // 落盘内容可独立解析，模拟刷新后的新 JS 上下文
    const raw = JSON.parse(storage.getItem(DRAFT_STORAGE_KEY)!)
    const persisted = raw.find((draft: { draftId: string }) => draft.draftId === DRAFT_ID)
    assert.equal(persisted.start.coord, reopened.start.coord)
    assert.equal(persisted.end.coord, reopened.end.coord)
  })

  test('非坐标字段与坐标槽位分别保存，互不覆盖', () => {
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    saveDraftValue(DRAFT_ID, '行进日期', '2026-12-04')
    const draft = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    assert.equal(draft.values['行进日期'], '2026-12-04')
    assert.equal(draft.start.pointCode, 'X1')
  })
})

describe('两个窗口对同一草稿并发编辑', () => {
  test('分别改起点和终点，合并后任一输入都不丢', () => {
    // 窗口 A 填起点
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    // 模拟窗口 B 在同一存储上填终点（同进程内再次调用即等价于另一标签页的写盘合并）
    saveSlotInput(DRAFT_ID, 'end', 'X2')
    const merged = listRouteDrafts().find((draft) => draft.draftId === DRAFT_ID)!
    assert.equal(merged.start.pointCode, 'X1')
    assert.equal(merged.end.pointCode, 'X2')
    assert.equal(merged.conflicts.length, 0)
  })

  test('同槽位两套手工坐标产生冲突，静默覆盖不会发生，选定后才能提交', () => {
    saveSlotInput(DRAFT_ID, 'start', '30.10,120.01')
    saveSlotInput(DRAFT_ID, 'end', '30.30,120.03')
    // 第二条对起点的不同输入（绕过解析直接写另一套坐标，模拟另一窗口的落盘）
    const before = listRouteDrafts().find((draft) => draft.draftId === DRAFT_ID)!
    const stored = JSON.parse(storage.getItem(DRAFT_STORAGE_KEY)!)
    const remoteDraft = structuredClone(before)
    remoteDraft.start = {
      ...remoteDraft.start,
      coord: '30.99,120.99',
      source: 'manual',
      pointCode: '',
      revision: 0,
      input: '30.99,120.99',
      localInput: '30.99,120.99',
      updatedAt: Date.now() + 1,
    }
    storage.setItem(
      DRAFT_STORAGE_KEY,
      JSON.stringify(stored.map((item: { draftId: string }) =>
        item.draftId === DRAFT_ID ? remoteDraft : item,
      )),
    )
    // 本窗口再次写入（终点小改动触发与远端落盘合并）
    saveSlotInput(DRAFT_ID, 'end', '30.31,120.03')
    const draft = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    const conflict = draft.conflicts.find((item) => item.slot === 'start')
    assert.ok(conflict, '同一槽位的两套坐标必须登记为冲突')
    const coords = conflict!.options.map((option) => option.coord).sort()
    assert.deepEqual(coords, ['30.10,120.01', '30.99,120.99'])
    // 未处理冲突时提交被拒
    const blocked = submitRouteDraft(DRAFT_ID)
    assert.equal(blocked.ok, false)
    assert.match(blocked.message, /选定一套/)
    // 选定本窗口的一套后可提交，且只保存这一套
    const keep = conflict!.options.find((option) => option.coord === '30.10,120.01')!
    settleConflict(
      DRAFT_ID,
      'start',
      `${keep.source}|${keep.pointCode}|${keep.revision}|${keep.coord}`,
    )
    // 路线编号补齐
    saveDraftValue(DRAFT_ID, '负责人', '经办人')
    saveRouteCode(DRAFT_ID, 'ROUT-R14')
    const result = submitRouteDraft(DRAFT_ID)
    assert.equal(result.ok, true, result.message)
    const saved = listRows('route').find((row) => row.id === result.entryId)!
    assert.equal(saved['起点坐标'], '30.10,120.01')
    assert.equal(saved['终点坐标'], '30.31,120.03')
  })
})

describe('点位更正与草稿同步提交', () => {
  test('在采样点位确认 X2 后，R14 终点回写实际坐标，来源保留点位确认', () => {
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    saveSlotInput(DRAFT_ID, 'end', 'X2')
    const before = listRouteDrafts().find((draft) => draft.draftId === DRAFT_ID)!
    const oldEndCoord = before.end.coord
    const correction = correctPoint({
      pointCode: 'X2',
      correctedCoord: '30.2222,120.2222',
      altitude: '58m',
      operator: '核对员',
      reason: '复核更正',
    })
    assert.equal(correction.ok, true)
    const after = listRouteDrafts().find((draft) => draft.draftId === DRAFT_ID)!
    assert.equal(after.end.coord, '30.2222,120.2222')
    assert.equal(after.end.source, 'point')
    assert.equal(after.end.pointCode, 'X2')
    assert.equal(after.end.revision, 2)
    assert.equal(after.end.history[0].coord, oldEndCoord)
    // 待办清单同步：X2 已确认且被 R14 引用
    const todo = listPointTodos().find((item) => item.point.pointCode === 'X2')!
    assert.ok(todo.referencedBy.includes(DRAFT_ID))
    assert.equal(todo.point.status, '已确认')
  })

  test('更正后提交 R14，路线记录可回查 X2 的实际点位与来源', () => {
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    saveSlotInput(DRAFT_ID, 'end', 'X2')
    correctPoint({
      pointCode: 'X2',
      correctedCoord: '30.5555,120.6666',
      operator: '核对员',
      reason: '终核',
    })
    saveRouteCode(DRAFT_ID, 'ROUT-R14')
    const result = submitRouteDraft(DRAFT_ID)
    assert.equal(result.ok, true, result.message)
    const saved = listRows('route').find((row) => row.id === result.entryId)!
    assert.equal(saved['终点坐标'], '30.5555,120.6666')
    const provenance = String(saved['终点坐标来源'])
    assert.match(provenance, /X2/)
    assert.match(provenance, /30\.5555,120\.6666/)
    assert.equal(String(saved['复访草稿凭据']), DRAFT_ID)
    // 已提交草稿不再出现在待续填清单，但仍可回查
    assert.equal(listRouteDrafts().some((item) => item.draftId === DRAFT_ID), false)
    assert.equal(listRouteDrafts(true).some((item) => item.draftId === DRAFT_ID), true)
  })

  test('更正与草稿同时提交时只允许保存一套经确认坐标', () => {
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    saveSlotInput(DRAFT_ID, 'end', 'X2')
    correctPoint({ pointCode: 'X2', correctedCoord: '30.77,120.77', operator: '核对员', reason: '更正' })
    // 经办坚持采用更正前手工确认过的旧坐标：通过历史候选换回
    const draft = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    const oldRef = draft.end.history[0]
    adoptSlotRef(DRAFT_ID, 'end', oldRef)
    const switched = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    assert.equal(switched.end.coord, oldRef.coord)
    // 点位修订已到 r2，槽位持有的是 r1 旧坐标，提交必须先显式确认
    const blocked = submitRouteDraft(DRAFT_ID)
    assert.equal(blocked.ok, false)
    assert.match(blocked.message, /已更正/)
  })

  test('R14 填一半离开再回来续填，另一页更正点位后不产生伪冲突且可继续提交', () => {
    // 起点已填、终点只填一半（先只落起点），随后离开页面
    saveSlotInput(DRAFT_ID, 'start', 'X1')
    // 重新打开草稿：输入原样恢复
    resetDraftSession()
    const reopened = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    assert.equal(reopened.start.pointCode, 'X1')
    assert.equal(reopened.end.coord, '')
    // 在另一页（点位核对待办）更正 X2，本页随后引用它
    const correction = correctPoint({
      pointCode: 'X2',
      correctedCoord: '30.4444,120.4444',
      operator: '核对员',
      reason: '终点复核',
    })
    assert.equal(correction.ok, true)
    saveSlotInput(DRAFT_ID, 'end', 'X2')
    const draft = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    // 自己的更正与续填不应被当成双方冲突
    assert.deepEqual(draft.conflicts, [])
    assert.equal(draft.end.coord, '30.4444,120.4444')
    assert.equal(draft.start.pointCode, 'X1', '起点输入未受影响')
    saveRouteCode(DRAFT_ID, 'ROUT-R14')
    const result = submitRouteDraft(DRAFT_ID)
    assert.equal(result.ok, true, result.message)
  })
})

describe('历史点位号与过期输入', () => {
  test('历史号输入被识别为过期，回原点位重选后采用当前坐标', () => {
    const result = saveSlotInput(DRAFT_ID, 'start', 'LOCA-OLD-03')
    assert.equal(result.resolution.kind, 'expired')
    const reselect = reselectExpiredPoint(DRAFT_ID, 'start', 'X3')
    assert.equal(reselect.ok, true)
    const draft = listRouteDrafts().find((item) => item.draftId === DRAFT_ID)!
    assert.equal(draft.start.pointCode, 'X3')
    assert.ok(draft.start.coord.length > 0)
    assert.equal(draft.start.source, 'point')
  })

  test('撤回点位的输入同样可回原点位重选', () => {
    const result = saveSlotInput(DRAFT_ID, 'end', 'X9-OLD')
    assert.equal(result.resolution.kind, 'expired')
    const reselect = reselectExpiredPoint(DRAFT_ID, 'end', 'X9')
    assert.equal(reselect.ok, true)
  })
})

describe('通用登记弹窗草稿', () => {
  test('未提交输入按模块留存并可恢复，清空后不再残留', () => {
    saveFormDraft('bag', { 封袋编号: 'BAG-X', 含样品数: '' })
    assert.equal(getFormDraft('bag')['封袋编号'], 'BAG-X')
    clearFormDraft('bag')
    assert.deepEqual(getFormDraft('bag'), {})
  })

  test('不同模块草稿互不干扰', () => {
    saveFormDraft('bag', { 封袋编号: 'BAG-1' })
    saveFormDraft('photo', { 照片编号: 'PHOT-1' })
    assert.equal(getFormDraft('bag')['封袋编号'], 'BAG-1')
    assert.equal(getFormDraft('photo')['照片编号'], 'PHOT-1')
  })
})
