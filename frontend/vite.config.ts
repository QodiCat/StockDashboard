import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', 'APP_')
  const host = env.APP_HOST || '127.0.0.1'
  const targetHost = ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host
  const target = `http://${targetHost.includes(':') ? `[${targetHost}]` : targetHost}:${env.APP_PORT || '8000'}`

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': { target },
        '/ws': { target, ws: true },
      },
    },
  }
})
