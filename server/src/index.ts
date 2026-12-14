/**
 * ledon-relay entry point: load config, start the server, shut down cleanly
 * on SIGTERM / SIGINT (phone sockets are closed with 1001).
 */
import { createRelay } from './app.js';
import { ConfigError, loadConfig, type LoadedConfig } from './config.js';
import { createLogger, errorMessage } from './log.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function loadConfigOrExit(): LoadedConfig {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`ledon-relay: configuration error\n  ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const logger = createLogger();
  const { config, warnings } = loadConfigOrExit();
  for (const warning of warnings) logger.warn('config_warning', { message: warning });

  const relay = createRelay({ config, logger });
  const address = await relay.listen(config.port, config.host);
  logger.info('relay_started', {
    public_url: config.publicUrl,
    mcp_url: config.resourceUrl,
    port: address.port,
    consent_password: config.passwordIsDeviceToken ? 'device token' : 'LEDON_PASSWORD',
  });

  let stopping = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    logger.info('relay_stopping', { signal });
    setTimeout(() => {
      logger.error('relay_stop_timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    relay.close().then(
      () => {
        logger.info('relay_stopped');
        process.exit(0);
      },
      (error: unknown) => {
        logger.error('relay_stop_failed', { error: errorMessage(error) });
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error: unknown) => {
  process.stderr.write(`ledon-relay: failed to start: ${errorMessage(error)}\n`);
  process.exit(1);
});
