import { A2A_DEFAULT_PRIVATE_HOSTS } from '../env'
import { logger } from '../lib/logger'
import { A2AClientService } from './client-service'

/** Server policy cannot be enlarged by a UI registration or model tool input. */
export function createServerA2AService() {
  return new A2AClientService({
    network: {
      allowedPrivateHosts: (
        process.env.BROWSEROS_A2A_PRIVATE_HOSTS ?? A2A_DEFAULT_PRIVATE_HOSTS
      )
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    },
    logger: (record) => {
      if (record.phase === 'failed') logger.warn('A2A execution', { ...record })
      else if (record.phase === 'event')
        logger.debug('A2A execution', { ...record })
      else logger.info('A2A execution', { ...record })
    },
  })
}
