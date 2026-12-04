<template>
  <section class="draft-panel" data-testid="route-draft-panel">
    <header class="draft-head">
      <div>
        <h3>路线续填草稿</h3>
        <p class="page-desc">复访草稿凭据连接路线草稿清单与采样点位核对待办；切页、刷新或重开标签都能原样恢复未提交输入。</p>
      </div>
      <button class="btn" type="button" data-testid="new-route-draft" @click="addDraft">新建路线草稿</button>
    </header>

    <div v-for="draft in drafts" :key="draft.draftId" class="draft-card" :data-testid="`draft-${draft.draftId}`">
      <div class="draft-title-row">
        <strong>{{ draft.draftId }}</strong>
        <input
          v-model="routeCodeDraft[draft.draftId]"
          class="route-code-input"
          data-testid="draft-route-code"
          placeholder="路线编号，如 ROUT-R14"
          @change="onRouteCodeChange(draft.draftId)"
        />
        <span class="legend-item">更新 r{{ draft.baseRevision }}</span>
      </div>

      <div v-for="slotKey in slotKeys" :key="slotKey" class="slot-row" :data-testid="`slot-${draft.draftId}-${slotKey}`">
        <div class="slot-head">
          <span class="slot-label">{{ slotLabel(slotKey) }}</span>
          <button class="link" type="button" :data-testid="`open-slot-${draft.draftId}-${slotKey}`" @click="openSlot(draft, slotKey)">
            核对/续填
          </button>
        </div>
        <p class="slot-provenance" :data-testid="`provenance-${draft.draftId}-${slotKey}`">
          {{ provenance(draft[slotKey]) }}
        </p>
        <div v-if="conflictOf(draft, slotKey)" class="conflict-box" :data-testid="`conflict-${draft.draftId}-${slotKey}`">
          <strong class="error-text">两处坐标未交接，需要经办选定一套：</strong>
          <label v-for="option in conflictOf(draft, slotKey)!.options" :key="sig(option)" class="conflict-option">
            <input
              type="radio"
              :name="`conflict-${draft.draftId}-${slotKey}`"
              :value="sig(option)"
              :checked="conflictOf(draft, slotKey)!.resolution === sig(option)"
              @change="settle(draft.draftId, slotKey, sig(option))"
            />
            <span>{{ option.source === 'point' ? `点位 ${option.pointCode}（r${option.revision}）` : '手工录入' }}：{{ option.coord }}</span>
          </label>
        </div>
      </div>

      <div class="draft-meta">
        <input
          v-model="metaDraft[draft.draftId]['行进日期']"
          placeholder="行进日期"
          data-testid="draft-date"
          @change="saveMeta(draft.draftId, '行进日期')"
        />
        <input
          v-model="metaDraft[draft.draftId]['负责人']"
          placeholder="负责人"
          data-testid="draft-owner"
          @change="saveMeta(draft.draftId, '负责人')"
        />
        <input
          v-model="metaDraft[draft.draftId]['附注']"
          placeholder="附注"
          data-testid="draft-note"
          @change="saveMeta(draft.draftId, '附注')"
        />
      </div>

      <p v-if="submitErrors[draft.draftId]" class="error-text" data-testid="draft-submit-error">
        {{ submitErrors[draft.draftId] }}
      </p>
      <div class="page-actions">
        <button class="btn primary" type="button" :data-testid="`submit-draft-${draft.draftId}`" @click="submit(draft.draftId)">
          提交路线
        </button>
      </div>
    </div>

    <div v-if="submittedDrafts.length" class="submitted-wrap">
      <h4>已提交草稿回查</h4>
      <div v-for="draft in submittedDrafts" :key="draft.draftId" class="draft-card submitted" :data-testid="`submitted-${draft.draftId}`">
        <strong>{{ draft.draftId }} → {{ draft.routeCode }}</strong>
        <p class="slot-provenance">起点：{{ provenance(draft.start) }}</p>
        <p class="slot-provenance">终点：{{ provenance(draft.end) }}</p>
      </div>
    </div>

    <div v-if="editing" class="modal-backdrop" data-testid="slot-modal">
      <form class="modal" @submit.prevent="saveCurrentInput">
        <h3>{{ editing.draftId }} · {{ slotLabel(editing.slotKey) }}</h3>
        <label class="create-field">
          <span>输入点位编号（兼容历史点位号）或直接录入坐标</span>
          <input v-model="slotInput" data-testid="slot-input" placeholder="如 X2、LOCA-OLD-03 或 30.12,120.01" />
        </label>
        <p class="slot-provenance" data-testid="slot-current-provenance">当前：{{ provenance(editingSlot) }}</p>

        <div v-if="expiredPoint" class="conflict-box" data-testid="expired-box">
          <strong class="error-text">该点位编号已过期/撤回：{{ expiredPoint.pointCode }}（{{ expiredPoint.note }}）</strong>
          <div class="page-actions">
            <button class="btn primary" type="button" data-testid="reselect-point" @click="reselect">
              回原点位重选（采用当前坐标 {{ expiredPoint.coord }}）
            </button>
          </div>
        </div>

        <div v-if="editingSlot.history.length" class="history-box" data-testid="slot-history">
          <span class="slot-label">本槽位历史确认坐标（可换回，保留经办实际确认的来源）</span>
          <div v-for="ref in editingSlot.history" :key="sig(ref)" class="history-item">
            <span>{{ ref.source === 'point' ? `点位 ${ref.pointCode}（r${ref.revision}）` : '手工录入' }}：{{ ref.coord }}</span>
            <button class="link" type="button" :data-testid="`adopt-${sig(ref)}`" @click="adopt(ref)">采用这套</button>
          </div>
        </div>

        <div class="page-actions">
          <button class="btn" type="button" @click="editing = null">关闭</button>
          <button class="btn primary" type="submit" data-testid="save-slot-input">确认坐标</button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'

import {
  adoptSlotRef,
  createRouteDraft,
  draftConflicts,
  listRouteDrafts,
  onDraftStoreChange,
  reselectExpiredPoint,
  saveDraftValue,
  saveRouteCode,
  saveSlotInput,
  settleConflict,
  slotProvenance,
  submitRouteDraft,
} from '@/api/route-drafts'
import type { CoordinateConflict, CoordinateRef, CoordinateSlotKey, LocationPointMeta, RouteDraft, RouteSlotState } from '@/data/types'
import { SLOT_FIELDS } from '@/domain/route-draft'

const slotKeys: CoordinateSlotKey[] = ['start', 'end']

const drafts = ref<RouteDraft[]>([])
const submittedDrafts = ref<RouteDraft[]>([])
const routeCodeDraft = reactive<Record<string, string>>({})
const metaDraft = reactive<Record<string, Record<string, string>>>({})
const submitErrors = reactive<Record<string, string>>({})

const editing = ref<{ draftId: string; slotKey: CoordinateSlotKey } | null>(null)
const slotInput = ref('')
const expiredPoint = ref<LocationPointMeta | null>(null)

const blankSlot: RouteSlotState = {
  input: '',
  localInput: '',
  coord: '',
  source: 'manual',
  pointCode: '',
  revision: 0,
  updatedAt: 0,
  history: [],
}

const editingSlot = computed<RouteSlotState>(() => {
  if (!editing.value) return blankSlot
  const draft = drafts.value.find((item) => item.draftId === editing.value?.draftId)
  return draft ? draft[editing.value.slotKey] : blankSlot
})

let unsubscribe: () => void = () => {}

function refresh() {
  const all = listRouteDrafts(true)
  drafts.value = all.filter((draft) => !draft.submitted)
  submittedDrafts.value = all.filter((draft) => draft.submitted)
  for (const draft of all) {
    routeCodeDraft[draft.draftId] = draft.routeCode
    metaDraft[draft.draftId] = {
      行进日期: draft.values['行进日期'] ?? '',
      负责人: draft.values['负责人'] ?? '',
      附注: draft.values['附注'] ?? '',
    }
  }
}

onMounted(() => {
  refresh()
  unsubscribe = onDraftStoreChange(refresh)
})
onUnmounted(() => unsubscribe())

function slotLabel(slotKey: CoordinateSlotKey): string {
  return SLOT_FIELDS[slotKey]
}

function provenance(slot: RouteSlotState): string {
  return slotProvenance(slot)
}

function sig(ref: CoordinateRef): string {
  return `${ref.source}|${ref.pointCode}|${ref.revision}|${ref.coord}`
}

function conflictOf(draft: RouteDraft, slotKey: CoordinateSlotKey): CoordinateConflict | undefined {
  return draftConflicts(draft).find((conflict) => conflict.slot === slotKey)
}

function addDraft() {
  createRouteDraft('')
  refresh()
}

function onRouteCodeChange(draftId: string) {
  saveRouteCode(draftId, routeCodeDraft[draftId] ?? '')
  refresh()
}

function saveMeta(draftId: string, field: string) {
  saveDraftValue(draftId, field, metaDraft[draftId]?.[field] ?? '')
}

function openSlot(draft: RouteDraft, slotKey: CoordinateSlotKey) {
  editing.value = { draftId: draft.draftId, slotKey }
  const slot = draft[slotKey]
  slotInput.value = slot.localInput || slot.input
  expiredPoint.value = null
}

function saveCurrentInput() {
  if (!editing.value) return
  const { draftId, slotKey } = editing.value
  const { resolution } = saveSlotInput(draftId, slotKey, slotInput.value)
  if (resolution.kind === 'expired') {
    expiredPoint.value = resolution.point
    refresh()
    return
  }
  expiredPoint.value = null
  refresh()
}

function reselect() {
  if (!editing.value || !expiredPoint.value) return
  const result = reselectExpiredPoint(editing.value.draftId, editing.value.slotKey, expiredPoint.value.pointCode)
  if (result.ok) {
    expiredPoint.value = null
    refresh()
    const draft = drafts.value.find((item) => item.draftId === editing.value?.draftId)
    if (draft && editing.value) slotInput.value = draft[editing.value.slotKey].input
  }
}

function adopt(ref: CoordinateRef) {
  if (!editing.value) return
  adoptSlotRef(editing.value.draftId, editing.value.slotKey, ref)
  refresh()
}

function settle(draftId: string, slotKey: CoordinateSlotKey, signature: string) {
  settleConflict(draftId, slotKey, signature)
  refresh()
}

function submit(draftId: string) {
  const result = submitRouteDraft(draftId)
  if (!result.ok) {
    submitErrors[draftId] = result.message
  } else {
    delete submitErrors[draftId]
  }
  refresh()
}
</script>
