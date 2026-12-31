import { createVercelHandler } from '../dist/vercel-handler.js'

const handler = createVercelHandler()

export default {
  async fetch(request) {
    return handler.fetch(request)
  },
}
