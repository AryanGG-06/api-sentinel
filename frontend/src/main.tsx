import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './index.css'

function getRouterBasename(): string | undefined {
  const baseUrl = import.meta.env.BASE_URL
  if (!baseUrl || baseUrl === '/') return undefined
  try {
    const pathname = baseUrl.startsWith('http') ? new URL(baseUrl).pathname : baseUrl
    const trimmed = pathname.replace(/\/+$/, '')
    return trimmed || undefined
  } catch {
    return undefined
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter basename={getRouterBasename()}>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
)
