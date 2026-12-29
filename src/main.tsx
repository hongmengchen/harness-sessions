import './hd/styles.css'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { HarnessHistory } from './harness-history.tsx'
import { restoreInitialSidebarWidth } from './sidebar-width.mts'
import './style.css'
restoreInitialSidebarWidth(window)
createRoot(document.getElementById('root')!).render(<HarnessHistory />)
