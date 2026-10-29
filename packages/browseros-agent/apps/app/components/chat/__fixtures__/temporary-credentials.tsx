import { createRoot } from 'react-dom/client'
import { TemporaryCredentialsPrompt } from '../TemporaryCredentialsPrompt'

const conversationId = new URLSearchParams(location.search).get(
  'conversationId',
)
const container = document.getElementById('root')
if (!conversationId || !container) throw new Error('Invalid test fixture')
createRoot(container).render(
  <TemporaryCredentialsPrompt conversationId={conversationId} active />,
)
