import { startServer } from './index';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';

startServer({ port, host }).then((s) => {
  console.log(`PABLO server on http://localhost:${s.port}  (hot-seat page at /hotseat)`);
  const stop = () => void s.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
});
