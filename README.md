# 野外采样本

野外采样员离线记录采样点位和样品编号，封袋后拍照留证，回网后核对本机留存记录并同步提交。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

单元测试（用 esbuild 打包 TS 后交给 `node:test`，无需额外框架）：

```bash
cd frontend
npm test
```

## 路线续填草稿与点位核对的可靠性

路线记录与采样点位之间通过「复访草稿凭据」打通，解决切页、刷新、多标签页并发下的输入可靠性：

- **草稿留存与恢复**：未提交的路线输入按槽位（起点/终点）持久化在
  `localStorage`（键 `field-sampler:route-drafts`），切换页面、刷新或重开标签都原样恢复；
  各模块通用登记弹窗的未提交输入存在 `field-sampler:form-drafts`。
- **点位凭据与历史号兼容**：坐标槽位可填点位编号或直接录入坐标；历史点位号（别名）与已撤回
  点位会被识别为「过期输入」，提示回原点位按当前坐标重选，不丢失原输入文字。
- **两处同步更正**：在采样点位页核对/更正坐标后（`field-sampler:location-points`），
  所有引用该点位的路线草稿同步回写实际坐标，来源仍标记为「点位确认」并带修订号，
  旧坐标进入槽位历史可回查、可一键换回。
- **多标签页不静默覆盖**：写盘采用三路合并（本页基线 / 磁盘最新 / 本页新值），
  两个窗口分别改起点和终点时字段级合并互不丢失；同一槽位出现两套不同坐标时登记为冲突，
  两套候选都保留，必须由经办显式选定一套才能提交。
- **提交留痕**：提交时只保存一套经经办确认的坐标，并把坐标来源与草稿凭据随路线登记落盘，
  提交后可在「已提交草稿回查」和路线清单里回查实际点位。

领域纯逻辑在 `frontend/src/domain/route-draft.ts`，持久化在
`frontend/src/data/route-draft-store.ts`，视图服务在 `frontend/src/api/route-drafts.ts`，
对应页面面板为 `RouteDraftPanel.vue`（路线页）与 `LocationTodoPanel.vue`（点位页）。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 采样点位 | `location` | 采样点位 | 点位编号、经纬度值、海拔高度 |
| 样品登记 | `specimen` | 样品 | 样品编号、样品类型、采集深度 |
| 封袋记录 | `bag` | 封袋 | 封袋编号、含样品数、封袋时间 |
| 现场拍照 | `photo` | 照片 | 照片编号、拍摄时间、拍摄对象 |
| 路线记录 | `route` | 路线 | 路线编号、起点坐标、终点坐标 |
| 环境条件 | `env_cond` | 环境条件 | 记录时间、温度读数、湿度读数 |
| 地层描述 | `stratum` | 地层 | 描述编号、地层深度、岩性类型 |
| 工具管理 | `tool` | 工具 | 工具名称、规格型号、领用状态 |
| 污染防控 | `contamination` | 污染防控 | 防控编号、风险类型、防控措施 |
| 流转链条 | `chain` | 流转 | 流转编号、样品编号、交接人员 |
| 标签打印 | `label` | 标签 | 标签编号、标签格式、打印数量 |
| 保存条件 | `preserve` | 保存条件 | 条件编号、温度范围、湿度范围 |
| 出发清单 | `checklist` | 出发清单 | 清单编号、任务区域、装备项目 |
| 回网同步 | `sync` | 回网同步 | 同步批次、同步时间、同步条数 |
| 平行样品 | `duplicate` | 平行样 | 平行编号、原始样品、采样比例 |
| 盲样插入 | `blind` | 盲样 | 盲样编号、插入批次、插入位置 |
| 钻孔记录 | `borehole` | 钻孔 | 钻孔编号、开孔直径、终孔深度 |
| 水样采集 | `water_sample` | 水样 | 水样编号、采样深度、浊度值NTU |
| 气体检测 | `gas` | 气体检测 | 检测位置、气体类型、浓度读数 |
| 地质素描 | `geo_desc` | 地质素描 | 素描编号、素描对象、岩石类型 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `field-sampler:entries` 这一项，或调用 `resetModule(模块)`。
