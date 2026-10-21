import { A2AClientService } from '../../a2a'
import { logger } from '../../lib/logger'

/** Runtime policy belongs to the local server, never the untrusted request body. */
export function createServerA2AService() {
  const configuredHosts = process.env.BROWSEROS_A2A_PRIVATE_HOSTS ?? ''
  return new A2AClientService({
    network: {
      allowedPrivateHosts: configuredHosts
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
