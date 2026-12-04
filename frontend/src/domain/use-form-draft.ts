import { ref, watch } from 'vue'

import {
  clearFormDraft,
  getFormDraft,
  onFormDraftChange,
  saveFormDraft,
} from '@/api/route-drafts'

/**
 * 通用登记弹窗的未提交输入留存：
 * 切换页面（组件卸载）或刷新后重新打开，仍能恢复还没提交的输入；
 * 另一标签页改动同模块草稿时，本标签页也会同步，不静默覆盖。
 */
export function useFormDraft(moduleKey: string, fields: string[]) {
  const blank = (): Record<string, string> =>
    Object.fromEntries(fields.map((field) => [field, '']))
  const createValues = ref<Record<string, string>>({ ...blank(), ...getFormDraft(moduleKey) })
  const restored = ref(Object.keys(getFormDraft(moduleKey)).length > 0)
  // 本标签页自己触发的写事件不再回灌，避免 watch -> 事件 -> 再 watch 的空转
  let applying = false

  const stopWatch = watch(
    createValues,
    (values) => {
      applying = true
      saveFormDraft(moduleKey, values)
    },
    { deep: true },
  )

  const stopListen = onFormDraftChange(() => {
    if (applying) {
      applying = false
      return
    }
    const saved = getFormDraft(moduleKey)
    if (saved && Object.keys(saved).length) {
      createValues.value = { ...blank(), ...saved }
      restored.value = true
    }
  })

  function resetDraft() {
    applying = true
    createValues.value = blank()
    clearFormDraft(moduleKey)
    restored.value = false
  }

  function dropDraft() {
    stopWatch()
    stopListen()
  }

  return { createValues, restored, resetDraft, dropDraft }
}
