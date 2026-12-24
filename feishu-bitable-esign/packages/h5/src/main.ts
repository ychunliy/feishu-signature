import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { canonicalSigningUrl } from './canonical-url'

const canonical = canonicalSigningUrl(window.location.href, import.meta.env.VITE_API_BASE_URL || '')
if (canonical) window.location.replace(canonical)
else createApp(App).mount('#app')
