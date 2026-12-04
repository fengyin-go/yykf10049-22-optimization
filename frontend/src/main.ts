import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { initRouteDraftSync } from './api/route-drafts'
import './styles/global.css'

// 先接通跨标签页 storage 同步，再挂载应用
initRouteDraftSync()

const app = createApp(App)
app.use(router)
app.mount('#app')
