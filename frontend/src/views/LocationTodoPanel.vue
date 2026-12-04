<template>
  <section class="draft-panel" data-testid="location-todo-panel">
    <header class="draft-head">
      <div>
        <h3>采样点位核对待办</h3>
        <p class="page-desc">点位编号与经纬度在此核对；确认更正后同步回写引用该点位的路线续填待办，两处结果一致，坐标来源保留为「点位确认」。</p>
      </div>
    </header>

    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>点位编号</th>
            <th>当前经纬度</th>
            <th>海拔</th>
            <th>核对状态</th>
            <th>修订</th>
            <th>被路线草稿引用</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="todo in todos" :key="todo.point.pointCode" :data-testid="`point-row-${todo.point.pointCode}`" :data-pending="String(todo.pending)">
            <td>
              {{ todo.point.pointCode }}
              <span v-if="todo.point.aliases.length" class="alias-tag">历史号：{{ todo.point.aliases.join('、') }}</span>
            </td>
            <td data-testid="point-coord">{{ todo.point.coord }}</td>
            <td>{{ todo.point.altitude }}</td>
            <td>
              <span class="legend-item">{{ todo.point.status }}</span>
              <span v-if="todo.referencedBy.length" class="alias-tag">待办：{{ todo.referencedBy.join('、') }}</span>
            </td>
            <td>r{{ todo.point.revision }}</td>
            <td>{{ todo.referencedBy.length ? todo.referencedBy.join('、') : '—' }}</td>
            <td>
              <button class="link" type="button" :data-testid="`correct-point-${todo.point.pointCode}`" @click="openCorrect(todo.point)">
                核对/更正坐标
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="correcting" class="modal-backdrop" data-testid="correct-modal">
      <form class="modal" @submit.prevent="submitCorrect">
        <h3>点位核对：{{ correcting.pointCode }}</h3>
        <p class="slot-provenance">当前坐标：{{ correcting.coord }}（r{{ correcting.revision }}），提交后将生成 r{{ correcting.revision + 1 }}</p>
        <label class="create-field">
          <span>更正后经纬度（经办实际核对的坐标）</span>
          <input v-model="form.correctedCoord" data-testid="correct-coord" required />
        </label>
        <label class="create-field">
          <span>海拔高度</span>
          <input v-model="form.altitude" data-testid="correct-altitude" />
        </label>
        <label class="create-field">
          <span>经办人</span>
          <input v-model="form.operator" data-testid="correct-operator" />
        </label>
        <label class="create-field">
          <span>更正原因</span>
          <input v-model="form.reason" data-testid="correct-reason" />
        </label>
        <div v-if="correctionHistory.length" class="history-box" data-testid="correction-history">
          <span class="slot-label">更正记录（路线可回查实际点位）</span>
          <div v-for="item in correctionHistory" :key="item.timestamp" class="history-item">
            <span>{{ item.fromCoord }} → {{ item.correctedCoord }}，{{ item.operator }}，{{ item.reason }}</span>
          </div>
        </div>
        <p v-if="errorMessage" class="error-text" data-testid="correct-error">{{ errorMessage }}</p>
        <div class="page-actions">
          <button class="btn" type="button" @click="correcting = null">取消</button>
          <button class="btn primary" type="submit" data-testid="submit-correct">确认更正并同步路线草稿</button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'

import { correctPoint, listPointTodos, onDraftStoreChange } from '@/api/route-drafts'
import type { LocationPointMeta, PointCorrection } from '@/data/types'

type Todo = ReturnType<typeof listPointTodos>[number]

const todos = ref<Todo[]>([])
const correcting = ref<LocationPointMeta | null>(null)
const errorMessage = ref('')
const form = reactive({ correctedCoord: '', altitude: '', operator: '', reason: '' })

const correctionHistory = computed<PointCorrection[]>(() => correcting.value?.corrections ?? [])

let unsubscribe: () => void = () => {}

function refresh() {
  todos.value = listPointTodos()
}

onMounted(() => {
  refresh()
  unsubscribe = onDraftStoreChange(refresh)
})
onUnmounted(() => unsubscribe())

function openCorrect(point: LocationPointMeta) {
  correcting.value = point
  errorMessage.value = ''
  form.correctedCoord = point.coord
  form.altitude = point.altitude
  form.operator = ''
  form.reason = ''
}

function submitCorrect() {
  if (!correcting.value) return
  const result = correctPoint({
    pointCode: correcting.value.pointCode,
    correctedCoord: form.correctedCoord,
    altitude: form.altitude,
    operator: form.operator,
    reason: form.reason,
  })
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  correcting.value = null
  refresh()
}
</script>
