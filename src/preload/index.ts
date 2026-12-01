import { contextBridge } from 'electron'
import { API_VERSION, type LiteApi } from '@shared/ipc'
import { logSourcesBridge, pipelinesBridge, signaturesBridge, ticketsBridge } from './api/pipelines-bridge'
import { aiBridge } from './api/ai-bridge'
import { companyContextBridge } from './api/context-bridge'
import { dashboardBridge } from './api/dashboard-bridge'
import { preferencesBridge } from './api/preferences-bridge'
import { reviewsBridge } from './api/reviews-bridge'
import { runsBridge } from './api/runs-bridge'
import { systemBridge } from './api/system-bridge'

const api: LiteApi = { apiVersion: API_VERSION, system: systemBridge, runs: runsBridge, pipelines: pipelinesBridge, signatures: signaturesBridge, logSources: logSourcesBridge, dashboard: dashboardBridge, reviews: reviewsBridge, tickets: ticketsBridge, context: companyContextBridge, ai: aiBridge, preferences: preferencesBridge }

contextBridge.exposeInMainWorld('lite', api)
