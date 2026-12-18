import React from 'react'
import { createRoot } from 'react-dom/client'
import { HarnessHistory } from './harness-history.jsx'
import { restoreInitialSidebarWidth } from './sidebar-width.mjs'
import './style.css'
restoreInitialSidebarWidth(window)
createRoot(document.getElementById('root')).render(<HarnessHistory/>)
